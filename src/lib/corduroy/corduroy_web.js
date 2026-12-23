/**
 * An agent in the web page: the core and the loop, with the web page's model, extensions and log.
 *
 * ```js
 * const agent = new Agent({
 *   provider: { complete: async (request, onPiece) => reply }, // chat-completions shape
 *   model: "qwen3-0.6b",
 *   system: "You are a careful assistant.",
 *   events: saved,                     // events to open over, as `events()` gave them
 *   store: { commit: (events) => {} }, // where each commit is kept, before it is shown
 *   maxTurns: 12, maxSeconds: 120, maxOutputTokens: 4096, // the run's budgets
 * });
 * agent.extension("workspace", { tools: [{ name, description, inputSchema, run }] });
 * agent.watch(null, (shown) => {});    // what the model is writing, never recorded
 * const outcome = await agent.run("list the files");
 * ```
 */
export class Agent {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        AgentFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_agent_free(ptr, 0);
    }
    /**
     * Answer the gate that asked about the call `call` of `session`: `{allow: true}` or
     * `{deny: reason}`. Resolves to the outcome, as [`run`](Self::run) does.
     * @param {string} session
     * @param {string} call
     * @param {any} answer
     * @returns {Promise<any>}
     */
    answer(session, call, answer) {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(session, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passStringToWasm0(call, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.agent_answer(this.__wbg_ptr, ptr0, len0, ptr1, len1, answer);
        return ret;
    }
    /**
     * Take on the run of `session` (the main one if none is named) where the log left it,
     * as an agent opened over saved events does once its extensions are plugged in: a run
     * cut short goes on, and each call still waiting on a promise that was lost with the
     * web page is made again if its tool is `replaySafe`, or fails, which the model is
     * told. Resolves to the outcome, as [`run`](Self::run) does; a run that ended is
     * handed back as it ended.
     * @param {string | null} [session]
     * @returns {Promise<any>}
     */
    continueRun(session) {
        var ptr0 = isLikeNone(session) ? 0 : passStringToWasm0(session, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        var len0 = WASM_VECTOR_LEN;
        const ret = wasm.agent_continueRun(this.__wbg_ptr, ptr0, len0);
        return ret;
    }
    /**
     * What the agent holds: its tools, gates and secrets, by name.
     * @returns {any}
     */
    describe() {
        const ret = wasm.agent_describe(this.__wbg_ptr);
        return ret;
    }
    /**
     * Every event of the stream, or of `session` if one is named, oldest first, as the
     * store is handed them: what a web page keeps to open the agent again.
     *
     * # Errors
     *
     * If the store cannot be read.
     * @param {string | null} [session]
     * @returns {any}
     */
    events(session) {
        var ptr0 = isLikeNone(session) ? 0 : passStringToWasm0(session, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        var len0 = WASM_VECTOR_LEN;
        const ret = wasm.agent_events(this.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * Plug in an extension named `name`, made of what `parts` holds: `tools` (each a spec
     * with `run`, a function of the parsed input that returns the result or a promise of
     * it), `prompt` (a function that returns a part of the system prompt) and `gate` (a
     * function of the decision point and the request that returns a verdict).
     *
     * A call whose `run` returns a promise is an errand: it waits in the log for the signal
     * `<name>/<call id>`, and the agent brings it once the promise settles. A tool marked
     * `errand: true` is one from the start: `run` is called only when the agent carries its
     * call out, one call at a time in the order the model asked, so a step's calls do not
     * overlap. A call that still waits when the web page is loaded again is made again by
     * [`continueRun`](Self::continue_run) if its tool is `replaySafe`, and fails if not.
     *
     * # Errors
     *
     * Why a part could not be read: a tool with no name or no `run`.
     * @param {string} name
     * @param {any} parts
     */
    extension(name, parts) {
        const ptr0 = passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.agent_extension(this.__wbg_ptr, ptr0, len0, parts);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * An agent over `options`: `provider` (required), `model`, `system`, `events`, `store`
     * and the run's budgets, `maxTurns`, `maxSeconds` and `maxOutputTokens` (which needs
     * the model to say what each reply cost). See the type's own documentation.
     *
     * # Errors
     *
     * Why the agent could not be made: no provider, events that do not read, or a harness
     * that would not open over them.
     * @param {any} options
     */
    constructor(options) {
        const ret = wasm.agent_new(options);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        AgentFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Record `drafts` as one commit, from `source` (`plugin:<name>` or `harness`): each is
     * `{topic, payload, session?}`. This is how an add-on host the web page runs records what
     * its add-ons did (`state/set`, `plugin/log`, `capability/denied`), as the reference one
     * does: an extension's own events, after the call that raised them returned.
     *
     * # Errors
     *
     * Why not: a source that is not a plugin or the harness, a draft with no topic, or a
     * log that refused the commit.
     * @param {string} source
     * @param {any} drafts
     */
    record(source, drafts) {
        const ptr0 = passStringToWasm0(source, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.agent_record(this.__wbg_ptr, ptr0, len0, drafts);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Run `prompt` in `session` (the main one if none is named) until the run ends, or
     * waits for a person. Tools that answer with a promise are waited for along the way.
     * Resolves to the outcome: `{status, session, answer?, reason?, asks?, waits?}`.
     * @param {string} prompt
     * @param {string | null} [session]
     * @returns {Promise<any>}
     */
    run(prompt, session) {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(prompt, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = isLikeNone(session) ? 0 : passStringToWasm0(session, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.agent_run(this.__wbg_ptr, ptr0, len0, ptr1, len1);
        return ret;
    }
    /**
     * The value of the secret `name`, to be written into a request to `url`: only if the
     * secret may go to that URL: over HTTPS or to this machine, and to a host name it lists.
     *
     * # Errors
     *
     * Why not: no such secret, a URL with no host name or over plain HTTP, a host name or port
     * the secret does not list, or no value.
     * @param {string} name
     * @param {string} url
     * @returns {string}
     */
    secretFor(name, url) {
        let deferred4_0;
        let deferred4_1;
        try {
            let ptr0, len0, ptr1, len1;
            try {
                ptr0 = passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passStringToWasm0(url, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                len1 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
                throw e;
            }
            const ret = wasm.agent_secretFor(this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var ptr3 = ret[0];
            var len3 = ret[1];
            if (ret[3]) {
                ptr3 = 0; len3 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred4_0 = ptr3;
            deferred4_1 = len3;
            return getStringFromWasm0(ptr3, len3);
        } finally {
            wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
        }
    }
    /**
     * Register the secret `name`, whose value `reveal` returns when asked, going only to
     * the host names `hosts` if they are given.
     *
     * # Errors
     *
     * Why it could not be registered: a secret of that name is there already.
     * @param {string} name
     * @param {Function} reveal
     * @param {string[] | null} [hosts]
     */
    secret(name, reveal, hosts) {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = isLikeNone(hosts) ? 0 : passArrayJsValueToWasm0(hosts, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__externref_drop_slice(ptr1, len1); wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.agent_secret(this.__wbg_ptr, ptr0, len0, reveal, ptr1, len1);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Start the session `name`, beneath `parent` if one is given.
     *
     * # Errors
     *
     * Why it could not be started: a session of that name is there already.
     * @param {string} name
     * @param {string | null} [parent]
     * @returns {string}
     */
    startSession(name, parent) {
        let deferred4_0;
        let deferred4_1;
        try {
            let ptr0, len0, ptr1, len1;
            try {
                ptr0 = passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = isLikeNone(parent) ? 0 : passStringToWasm0(parent, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                len1 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
                throw e;
            }
            const ret = wasm.agent_startSession(this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var ptr3 = ret[0];
            var len3 = ret[1];
            if (ret[3]) {
                ptr3 = 0; len3 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred4_0 = ptr3;
            deferred4_1 = len3;
            return getStringFromWasm0(ptr3, len3);
        } finally {
            wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
        }
    }
    /**
     * Ask the run under way in `session` to stop. `true` if one was under way.
     *
     * # Errors
     *
     * If there is no such session.
     * @param {string | null} [session]
     * @returns {boolean}
     */
    stop(session) {
        var ptr0 = isLikeNone(session) ? 0 : passStringToWasm0(session, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        var len0 = WASM_VECTOR_LEN;
        const ret = wasm.agent_stop(this.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] !== 0;
    }
    /**
     * Call `listener` with each event whose topic matches `topics` (`*` for all), as it is
     * committed. A listener only tells (a queue, a redraw): it must not drive the agent.
     * Returns the number that [`unsubscribe`](Self::unsubscribe) takes.
     * @param {string} topics
     * @param {Function} listener
     * @returns {number}
     */
    subscribe(topics, listener) {
        const ptr0 = passStringToWasm0(topics, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.agent_subscribe(this.__wbg_ptr, ptr0, len0, listener);
        return ret >>> 0;
    }
    /**
     * Stop calling the listener `number`.
     * @param {number} number
     */
    unsubscribe(number) {
        wasm.agent_unsubscribe(this.__wbg_ptr, number);
    }
    /**
     * Stop calling the watcher `number`.
     * @param {number} number
     */
    unwatch(number) {
        wasm.agent_unwatch(this.__wbg_ptr, number);
    }
    /**
     * Call `watcher` with what the model of `session` (of every session, if none is
     * named) is writing, as it writes it: the live channel, a preview that is never
     * recorded (see [`record::shown`] for what it is handed). It is called from a task of
     * its own, after the run has gone on, and may be slower than the model: older pieces
     * are then let go and it is told so. Returns the number that
     * [`unwatch`](Self::unwatch) takes.
     * @param {string | null | undefined} session
     * @param {Function} watcher
     * @returns {number}
     */
    watch(session, watcher) {
        var ptr0 = isLikeNone(session) ? 0 : passStringToWasm0(session, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        var len0 = WASM_VECTOR_LEN;
        const ret = wasm.agent_watch(this.__wbg_ptr, ptr0, len0, watcher);
        return ret >>> 0;
    }
}
if (Symbol.dispose) Agent.prototype[Symbol.dispose] = Agent.prototype.free;

/**
 * Whether `grants` (as [`record::grants`] reads them) let `capability` reach `resource`:
 * nothing if they do, and why not if they do not. The core's own rule, for an add-on host
 * the web page runs.
 *
 * # Errors
 *
 * If `grants` do not read.
 * @param {any} grants
 * @param {string} capability
 * @param {string} resource
 * @returns {string | undefined}
 */
export function denied(grants, capability, resource) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(capability, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(resource, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.denied(grants, ptr0, len0, ptr1, len1);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    let v3;
    if (ret[0] !== 0) {
        v3 = getStringFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    }
    return v3;
}

/**
 * The call this thread serves, `{session, call, stopping}`, or `null` when it serves none:
 * what an add-on host the web page runs tells an add-on of the session it serves.
 * @returns {any}
 */
export function served() {
    const ret = wasm.served();
    return ret;
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_208446807d0d1e30: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg___wbindgen_boolean_get_4f1baf9a00be3c74: function(arg0) {
            const v = arg0;
            const ret = typeof(v) === 'boolean' ? v : undefined;
            return isLikeNone(ret) ? 0xFFFFFF : ret ? 1 : 0;
        },
        __wbg___wbindgen_is_function_741ff2bb612836f5: function(arg0) {
            const ret = typeof(arg0) === 'function';
            return ret;
        },
        __wbg___wbindgen_is_null_c22311b1cc228e3a: function(arg0) {
            const ret = arg0 === null;
            return ret;
        },
        __wbg___wbindgen_is_undefined_be5b34249ff1fc15: function(arg0) {
            const ret = arg0 === undefined;
            return ret;
        },
        __wbg___wbindgen_number_get_934b640d0889af78: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'number' ? obj : undefined;
            getDataViewMemory0().setFloat64((arg0 >>> 0) + 8 * 1, isLikeNone(ret) ? 0 : ret, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, !isLikeNone(ret), true);
        },
        __wbg___wbindgen_string_get_7ce8eee7fd327545: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'string' ? obj : undefined;
            var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            var len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg__wbg_cb_unref_09736879a3f67559: function(arg0) {
            arg0._wbg_cb_unref();
        },
        __wbg_apply_bfe2b07b146427e2: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = arg0.apply(arg1, arg2);
            return ret;
        }, arguments); },
        __wbg_call_a410eb4b59ed5965: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = arg0.call(arg1, arg2);
            return ret;
        }, arguments); },
        __wbg_from_eac91875c8a5ffa4: function(arg0) {
            const ret = Array.from(arg0);
            return ret;
        },
        __wbg_get_2080c49015e35254: function() { return handleError(function (arg0, arg1) {
            const ret = Reflect.get(arg0, arg1);
            return ret;
        }, arguments); },
        __wbg_get_unchecked_e6325ad374eff861: function(arg0, arg1) {
            const ret = arg0[arg1 >>> 0];
            return ret;
        },
        __wbg_instanceof_Error_74e3cca0c4a69161: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Error;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_Promise_59148c6049d0e3a0: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Promise;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_length_b03a0fabb109b1e9: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_message_43d8c8f1d543a349: function(arg0) {
            const ret = arg0.message;
            return ret;
        },
        __wbg_new_37eb45aaf5eeb820: function() {
            const ret = new Array();
            return ret;
        },
        __wbg_new_787b9fb330d55d78: function(arg0, arg1) {
            const ret = new Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_new_typed_e09da9dae6ee5935: function(arg0, arg1) {
            try {
                var state0 = {a: arg0, b: arg1};
                var cb0 = (arg0, arg1) => {
                    const a = state0.a;
                    state0.a = 0;
                    try {
                        return wasm_bindgen_24ce06a8a571985a___convert__closures_____invoke___js_sys_c10f3d1bc3a18527___Function_fn_wasm_bindgen_24ce06a8a571985a___JsValue_____wasm_bindgen_24ce06a8a571985a___sys__Undefined___js_sys_c10f3d1bc3a18527___Function_fn_wasm_bindgen_24ce06a8a571985a___JsValue_____wasm_bindgen_24ce06a8a571985a___sys__Undefined_______true_(a, state0.b, arg0, arg1);
                    } finally {
                        state0.a = a;
                    }
                };
                const ret = new Promise(cb0);
                return ret;
            } finally {
                state0.a = 0;
            }
        },
        __wbg_now_463ac581d2fc7ea3: function() {
            const ret = Date.now();
            return ret;
        },
        __wbg_parse_c3f72b5a24f83c01: function() { return handleError(function (arg0, arg1) {
            const ret = JSON.parse(getStringFromWasm0(arg0, arg1));
            return ret;
        }, arguments); },
        __wbg_push_c9f4893fc209f768: function(arg0, arg1) {
            const ret = arg0.push(arg1);
            return ret;
        },
        __wbg_queueMicrotask_1e8503a8a690f0a3: function(arg0) {
            const ret = arg0.queueMicrotask;
            return ret;
        },
        __wbg_queueMicrotask_4a1a4d8dd332373b: function(arg0) {
            queueMicrotask(arg0);
        },
        __wbg_resolve_dbf78ab4942478b0: function(arg0) {
            const ret = Promise.resolve(arg0);
            return ret;
        },
        __wbg_static_accessor_GLOBAL_THIS_003ee833af9699fc: function() {
            const ret = typeof globalThis === 'undefined' ? undefined : globalThis;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_static_accessor_GLOBAL_e4293fb22cbe77da: function() {
            const ret = typeof global === 'undefined' ? undefined : global;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_static_accessor_SELF_53bb20457401453d: function() {
            const ret = typeof self === 'undefined' ? undefined : self;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_static_accessor_WINDOW_b5e0810bfecb7feb: function() {
            const ret = typeof window === 'undefined' ? undefined : window;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_stringify_0a0fbf2ef722380a: function() { return handleError(function (arg0) {
            const ret = JSON.stringify(arg0);
            return ret;
        }, arguments); },
        __wbg_then_656f253a5dd7d8ea: function(arg0, arg1, arg2) {
            const ret = arg0.then(arg1, arg2);
            return ret;
        },
        __wbg_then_e3f7f2d365708be8: function(arg0, arg1) {
            const ret = arg0.then(arg1);
            return ret;
        },
        __wbindgen_generic_0000000000000001: function(arg0, arg1) {
            // Cast intrinsic for `Closure(Closure { owned: true, function: Function { arguments: [Externref], shim_idx: 6, ret: Unit, inner_ret: Some(Unit) }, mutable: true }) -> Externref`.
            const ret = makeMutClosure(arg0, arg1, wasm_bindgen_24ce06a8a571985a___convert__closures_____invoke___wasm_bindgen_24ce06a8a571985a___JsValue______true_);
            return ret;
        },
        __wbindgen_generic_0000000000000002: function(arg0, arg1) {
            // Cast intrinsic for `Closure(Closure { owned: true, function: Function { arguments: [Externref], shim_idx: 90, ret: Result(Unit), inner_ret: Some(Result(Unit)) }, mutable: true }) -> Externref`.
            const ret = makeMutClosure(arg0, arg1, wasm_bindgen_24ce06a8a571985a___convert__closures_____invoke___wasm_bindgen_24ce06a8a571985a___JsValue__core_6a51abefd5362b2___result__Result_____wasm_bindgen_24ce06a8a571985a___JsError___true_);
            return ret;
        },
        __wbindgen_generic_0000000000000003: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            table.set(0, undefined);
            table.set(1024, undefined);
            table.set(1025, null);
            table.set(1026, true);
            table.set(1027, false);
        },
    };
    return {
        __proto__: null,
        "./corduroy_web_bg.js": import0,
    };
}

function wasm_bindgen_24ce06a8a571985a___convert__closures_____invoke___wasm_bindgen_24ce06a8a571985a___JsValue______true_(arg0, arg1, arg2) {
    wasm.wasm_bindgen_24ce06a8a571985a___convert__closures_____invoke___wasm_bindgen_24ce06a8a571985a___JsValue______true_(arg0, arg1, arg2);
}

function wasm_bindgen_24ce06a8a571985a___convert__closures_____invoke___wasm_bindgen_24ce06a8a571985a___JsValue__core_6a51abefd5362b2___result__Result_____wasm_bindgen_24ce06a8a571985a___JsError___true_(arg0, arg1, arg2) {
    const ret = wasm.wasm_bindgen_24ce06a8a571985a___convert__closures_____invoke___wasm_bindgen_24ce06a8a571985a___JsValue__core_6a51abefd5362b2___result__Result_____wasm_bindgen_24ce06a8a571985a___JsError___true_(arg0, arg1, arg2);
    if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
    }
}

function wasm_bindgen_24ce06a8a571985a___convert__closures_____invoke___js_sys_c10f3d1bc3a18527___Function_fn_wasm_bindgen_24ce06a8a571985a___JsValue_____wasm_bindgen_24ce06a8a571985a___sys__Undefined___js_sys_c10f3d1bc3a18527___Function_fn_wasm_bindgen_24ce06a8a571985a___JsValue_____wasm_bindgen_24ce06a8a571985a___sys__Undefined_______true_(arg0, arg1, arg2, arg3) {
    wasm.wasm_bindgen_24ce06a8a571985a___convert__closures_____invoke___js_sys_c10f3d1bc3a18527___Function_fn_wasm_bindgen_24ce06a8a571985a___JsValue_____wasm_bindgen_24ce06a8a571985a___sys__Undefined___js_sys_c10f3d1bc3a18527___Function_fn_wasm_bindgen_24ce06a8a571985a___JsValue_____wasm_bindgen_24ce06a8a571985a___sys__Undefined_______true_(arg0, arg1, arg2, arg3);
}

const AgentFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_agent_free(ptr, 1));

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

const CLOSURE_DTORS = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(state => wasm.__wbindgen_destroy_closure(state.a, state.b));

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function makeMutClosure(arg0, arg1, f) {
    const state = { a: arg0, b: arg1, cnt: 1 };
    const real = (...args) => {

        // First up with a closure we increment the internal reference
        // count. This ensures that the Rust closure environment won't
        // be deallocated while we're invoking it.
        state.cnt++;
        const a = state.a;
        state.a = 0;
        try {
            return f(a, state.b, ...args);
        } finally {
            state.a = a;
            real._wbg_cb_unref();
        }
    };
    real._wbg_cb_unref = () => {
        if (--state.cnt === 0) {
            wasm.__wbindgen_destroy_closure(state.a, state.b);
            state.a = 0;
            CLOSURE_DTORS.unregister(state);
        }
    };
    CLOSURE_DTORS.register(real, state, state);
    return real;
}

function passArrayJsValueToWasm0(array, malloc) {
    const ptr = malloc(array.length * 4, 4) >>> 0;
    for (let i = 0; i < array.length; i++) {
        const add = addToExternrefTable0(array[i]);
        getDataViewMemory0().setUint32(ptr + 4 * i, add, true);
    }
    WASM_VECTOR_LEN = array.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(bytes) {
    numBytesDecoded += bytes.length;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
        cachedTextDecoder.decode();
        numBytesDecoded = bytes.length;
    }
    return cachedTextDecoder.decode(bytes);
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedDataViewMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

let __wbg_init_promise;
async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;
    if (__wbg_init_promise === undefined) {
        __wbg_init_promise = __wbg_init_once(module_or_path);
        __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
    }
    return __wbg_init_promise;
}

async function __wbg_init_once(module_or_path) {

    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        throw new Error('Hand init the bytes of corduroy_web_bg.wasm.');
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
