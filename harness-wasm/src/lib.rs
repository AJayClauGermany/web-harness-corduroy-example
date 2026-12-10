//! One single-threaded WebAssembly instance per workbench turn. The host polls
//! the actual Corduroy run after each asynchronous browser model completion.
use std::cell::RefCell;
use std::future::{Future, poll_fn};
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll, Waker};

use async_trait::async_trait;
use corduroy_core::{EventStream, Message, Role, ToolCall, ToolError, ToolSpec, tool_fn};
use corduroy_harness::{Harness, ModelReply, ModelRequest, Provider, ProviderError, Status, Usage};
use serde_json::{Value, json};

#[link(wasm_import_module = "browser")]
unsafe extern "C" {
    fn notify(kind: u32, ptr: *const u8, len: usize);
    fn now_ms() -> f64;
    fn input_length() -> usize;
    fn copy_input(ptr: *mut u8, len: usize);
}

fn input() -> Value {
    // The host copies exactly this many bytes into the supplied allocation.
    let mut bytes = vec![0; unsafe { input_length() }];
    unsafe { copy_input(bytes.as_mut_ptr(), bytes.len()) };
    serde_json::from_slice(&bytes).expect("host JSON")
}

fn send(kind: u32, value: Value) {
    let data = value.to_string();
    unsafe { notify(kind, data.as_ptr(), data.len()) };
}

type Run = Pin<Box<dyn Future<Output = Result<String, String>>>>;
thread_local! {
    static RUN: RefCell<Option<Run>> = const { RefCell::new(None) };
    static REPLY: RefCell<Option<Value>> = const { RefCell::new(None) };
}

struct BrowserModel;

#[async_trait]
impl Provider for BrowserModel {
    async fn complete(&self, req: &ModelRequest) -> Result<ModelReply, ProviderError> {
        let mut messages = Vec::new();
        for msg in &req.messages {
            if msg.is_tool_results() {
                for result in msg.tool_results() {
                    messages.push(json!({"role":"tool", "content":result.output.to_text()}));
                }
            } else {
                let role = if msg.role == Role::User {
                    "user"
                } else {
                    "assistant"
                };
                let calls: Vec<_> = msg.tool_calls().map(|c| json!({
                    "name":c.name, "arguments":serde_json::from_str::<Value>(&c.input).unwrap_or_default()
                })).collect();
                messages.push(json!({"role":role, "content":msg.text_content(), "calls":calls}));
            }
        }
        let tools: Vec<_> = req.tools.iter().map(|t| json!({
            "name":t.name, "description":t.description,
            "parameters":serde_json::from_str::<Value>(&t.input_schema).expect("tool schema")
        })).collect();
        send(
            0,
            json!({"model": req.model, "system": req.system, "messages": messages, "tools": tools}),
        );
        let reply =
            poll_fn(|_| REPLY.with_borrow_mut(|r| r.take().map_or(Poll::Pending, Poll::Ready)))
                .await;
        let mut msg = Message::assistant();
        if let Some(text) = reply["text"].as_str().filter(|s| !s.is_empty()) {
            msg = msg.text(text);
        }
        if let Some(calls) = reply["calls"].as_array() {
            for call in calls {
                msg = msg.call(ToolCall::new(
                    call["id"].as_str().expect("call id"),
                    call["name"].as_str().expect("tool name"),
                    call["arguments"].to_string(),
                ));
            }
        }
        Ok(ModelReply::new(msg, Usage::default()))
    }
}

async fn run(config: Value) -> Result<String, String> {
    let events = EventStream::new().with_clock(|| unsafe { now_ms() } as u64);
    events.subscribe("tool/*", |event| {
        send(3, json!({"topic":event.topic,"payload":event.payload}));
    });
    let max_turns: u32 = serde_json::from_value(config["max_turns"].clone())
        .map_err(|_| "max_turns must be a whole number from 0 to 4294967295")?;
    let harness = Harness::resume(Arc::new(BrowserModel), Arc::new(events))
        .map_err(|e| e.to_string())?
        .with_system_prompt(config["system"].as_str().expect("system prompt"))
        .with_model(config["model"].as_str().ok_or("model must be a string")?)
        .with_max_turns(max_turns);
    for tool in config["tools"].as_array().expect("tool list") {
        let name = tool["name"].as_str().expect("tool name").to_owned();
        let spec = ToolSpec::new(
            &name,
            tool["description"].as_str().expect("description"),
            tool["parameters"].to_string(),
        )
        .read_only(name == "read")
        .result(1024, corduroy_harness::core::Keep::Head);
        let key = name.clone();
        harness
            .tools()
            .insert(
                key,
                Arc::new(tool_fn(spec, move |args| {
                    let args = serde_json::from_str::<Value>(args)
                        .map_err(|e| ToolError::InvalidInput(e.to_string()))?;
                    send(1, json!({"name":name,"arguments":args}));
                    let result = input();
                    if let Some(error) = result["error"].as_str() {
                        Err(ToolError::Failed(error.to_owned()))
                    } else {
                        Ok(result["output"].as_str().expect("tool output").to_owned())
                    }
                })),
            )
            .map_err(|e| e.to_string())?;
    }
    let outcome = harness
        .run(config["prompt"].as_str().expect("user prompt"))
        .await
        .map_err(|e| e.to_string())?;
    match outcome.status {
        Status::Finished { answer } => Ok(answer),
        Status::TurnLimitReached => Err(format!(
            "{} ({max_turns}). Change Max model turns per run in Configuration.",
            outcome.status
        )),
        other => Err(other.to_string()),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn start() {
    let config = input();
    RUN.with_borrow_mut(|r| *r = Some(Box::pin(run(config))));
}

#[unsafe(no_mangle)]
pub extern "C" fn supply_reply() {
    REPLY.with_borrow_mut(|r| *r = Some(input()));
}

#[unsafe(no_mangle)]
pub extern "C" fn step() {
    RUN.with_borrow_mut(|r| {
        let future = r.as_mut().expect("active run");
        if let Poll::Ready(result) = future
            .as_mut()
            .poll(&mut Context::from_waker(Waker::noop()))
        {
            *r = None;
            match result {
                Ok(answer) => send(2, json!({"answer":answer})),
                Err(error) => send(2, json!({"error":error})),
            }
        }
    });
}
