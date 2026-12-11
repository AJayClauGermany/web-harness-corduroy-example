// Corduroy's provider default, bounded by the space left after formatting the
// actual prompt and tool schemas for this particular generation pass.
export function outputBudget(request, model, inputTokens, planning = false) {
  const positive = (value) => Number.isSafeInteger(value) && value > 0;
  const physical = model.config?.max_position_embeddings;
  const windows = [request.context_tokens, physical].filter(positive);
  const contextWindow = windows.length ? Math.min(...windows) : undefined;
  const statedOutput = [request.output_tokens, model.generation_config?.max_new_tokens].find(
    positive,
  );
  const automatic =
    statedOutput ?? (contextWindow ? Math.max(1024, Math.floor(contextWindow / 4)) : 4096);
  const remaining = contextWindow === undefined ? Infinity : contextWindow - inputTokens;
  if (remaining <= 0) {
    const error = new Error(
      `The formatted prompt uses ${inputTokens} tokens and fills the ${contextWindow}-token context window. Shorten the input or attachment.`,
    );
    error.code = "context_full";
    throw error;
  }
  return {
    contextWindow,
    outputLimit: Math.min(request.max_tokens ?? automatic, remaining, planning ? 96 : Infinity),
  };
}
