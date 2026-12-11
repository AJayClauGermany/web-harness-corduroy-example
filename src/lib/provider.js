import ModelWorker from "./model-worker.js?worker&inline";

export class BrowserProvider {
  worker;

  dispose() {
    this.worker?.terminate();
    this.worker = undefined;
  }

  request(message, signal, onEvent) {
    signal.throwIfAborted();
    this.worker ??= new ModelWorker({ type: "module" });
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      const finish = (error, value) => {
        signal.removeEventListener("abort", stop);
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        if (error) {
          if (error.code !== "context_full") this.dispose();
          reject(error);
        } else resolve(value);
      };
      const stop = () => finish(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
      worker.onerror = (e) => finish(new Error(e.message || "The browser model worker stopped."));
      worker.onmessageerror = () => finish(new Error("Could not read the browser model response."));
      worker.onmessage = ({ data }) => {
        if (data.type === "done") finish(null, data.value);
        else if (data.type === "error")
          finish(Object.assign(new Error(data.message), { code: data.code }));
        else onEvent(data);
      };
      try {
        worker.postMessage(message);
      } catch (error) {
        finish(error);
      }
    });
  }
}
