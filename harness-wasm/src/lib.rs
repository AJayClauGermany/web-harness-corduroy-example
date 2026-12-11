//! One single-threaded WebAssembly instance per workbench turn. The host polls
//! the actual Corduroy run after each asynchronous browser model completion.
use std::cell::RefCell;
use std::future::{Future, poll_fn};
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll, Waker};
use std::time::Duration;

use async_trait::async_trait;
use corduroy_core::{Event, EventStream, Log, LogError, Message, Role, ToolCall, ToolSpec};
use corduroy_harness::{
    Harness, ModelReply, ModelRequest, Provider, ProviderError, Status, Usage, errand,
};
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

async fn browser_reply() -> Value {
    poll_fn(|_| REPLY.with_borrow_mut(|r| r.take().map_or(Poll::Pending, Poll::Ready))).await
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
        let reply = browser_reply().await;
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
        // Token counts let the harness keep `max_output_tokens` itself.
        let tokens = |key: &str| reply["usage"][key].as_u64();
        let usage = Usage::new(tokens("input_tokens"), tokens("output_tokens"));
        Ok(ModelReply::new(msg, usage))
    }
}

// The host keeps the tab's journal. Forward the native commit as one batch
// before the stream delivers its events to the harness.
struct BrowserJournal;

impl Log for BrowserJournal {
    fn commit(&mut self, batch: &[Event]) -> Result<(), LogError> {
        let entries = batch.iter().map(|event| json!({
            "id": event.id.get(), "time": event.time,
            "session": event.session.as_ref().map(|session| session.as_str()),
            "cause": event.cause.map(|cause| cause.get()), "source": event.source.to_string(),
            "topic": event.topic, "payload": event.payload
        })).collect();
        send(3, Value::Array(entries));
        Ok(())
    }
}

/// The signal prefix of the browser's workspace tools: each call waits for
/// `workspace/<call id>`, which the harness brings once the browser has done the work.
const WORKSPACE: &str = "workspace";

async fn run(config: Value) -> Result<String, String> {
    let events = EventStream::new()
        .with_clock(|| unsafe { now_ms() } as u64)
        .with_log(BrowserJournal);
    let max_turns: u32 = serde_json::from_value(config["max_turns"].clone())
        .map_err(|_| "max_turns must be a whole number from 0 to 4294967295")?;
    let mut harness = Harness::resume(Arc::new(BrowserModel), Arc::new(events))
        .map_err(|e| e.to_string())?
        .with_system_prompt(config["system"].as_str().expect("system prompt"))
        .with_model(config["model"].as_str().ok_or("model must be a string")?)
        .with_max_turns(max_turns);
    // The harness keeps both run budgets: time between model requests, by the clock
    // handed to the stream, and output from the token counts each reply reports.
    if let Some(seconds) = config["max_seconds"].as_f64() {
        let limit = Duration::try_from_secs_f64(seconds).map_err(|e| e.to_string())?;
        harness = harness.with_time_limit(limit);
    }
    if let Some(tokens) = config["max_output_tokens"].as_u64() {
        harness = harness.with_output_limit(tokens);
    }
    for tool in config["tools"].as_array().expect("tool list") {
        let name = tool["name"].as_str().expect("tool name").to_owned();
        let spec = ToolSpec::new(
            &name,
            tool["description"].as_str().expect("description"),
            tool["parameters"].to_string(),
        )
        .read_only(name == "read")
        .result(1024, corduroy_harness::core::Keep::Head);
        harness
            .tools()
            .insert(name, errand::tool(spec, WORKSPACE))
            .map_err(|e| e.to_string())?;
    }
    let outcome = harness
        .run(config["prompt"].as_str().expect("user prompt"))
        .await
        .map_err(|e| e.to_string())?;
    // The browser does each tool call the model asks for, in the order asked; the harness
    // records its trail, holds its result to the tool's budget and tells the model of a
    // failure as an error.
    let outcome = harness
        .carry_out(WORKSPACE, outcome, |errand| async move {
            let arguments = serde_json::from_str::<Value>(&errand.input)
                .map_err(|e| format!("The tool input is not JSON: {e}"))?;
            send(1, json!({"name": errand.tool, "arguments": arguments}));
            let reply = browser_reply().await;
            match reply["error"].as_str() {
                Some(error) => Err(error.to_owned()),
                None => reply["output"]
                    .as_str()
                    .map(ToOwned::to_owned)
                    .ok_or_else(|| "missing tool output".to_owned()),
            }
        })
        .await
        .map_err(|e| e.to_string())?;
    match outcome.status {
        Status::Finished { answer } | Status::CutOff { answer } => Ok(answer),
        Status::TurnLimitReached => Err(format!(
            "{} ({max_turns}). Change Max model turns per run in Configuration.",
            outcome.status
        )),
        Status::TimeLimitReached => Err("Run time limit reached.".to_owned()),
        Status::OutputLimitReached => Err(format!(
            "Run output limit reached ({} tokens).",
            config["max_output_tokens"]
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
