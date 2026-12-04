import Groq from "groq-sdk";

const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY,
});

// Preferred models, in order. GROQ_MODEL (comma-separated) overrides the head of the list.
const PREFERRED_MODELS = [
    ...(process.env.GROQ_MODEL || "").split(",").map((m) => m.trim()).filter(Boolean),
    "openai/gpt-oss-120b",
    "openai/gpt-oss-20b",
    "qwen/qwen3.8-27b",
    "llama-3.3-70b-versatile",
    "llama-3.1-8b-instant",
];

// Models that are not general chat models.
const NON_CHAT = /whisper|guard|orpheus|tts|safeguard|embed/i;

let workingModel = null; // last model that succeeded

// Errors where trying a different model can help.
const isModelError = (err) => {
    const status = err?.status;
    const code = err?.error?.error?.code || err?.error?.code || err?.code;
    const msg = String(err?.message || "");
    return (
        status === 404 ||
        code === "model_not_found" ||
        code === "model_decommissioned" ||
        /model.*(not exist|decommissioned|not found|not supported)/i.test(msg)
    );
};

const isTransientError = (err) => {
    const status = err?.status;
    return status === 429 || (status >= 500 && status < 600) || !status;
};

const discoverModels = async () => {
    try {
        const list = await groq.models.list();
        return list.data
            .filter((m) => m.active !== false && !NON_CHAT.test(m.id))
            .sort((a, b) => (b.context_window || 0) - (a.context_window || 0))
            .map((m) => m.id);
    } catch (e) {
        console.error("Groq model discovery failed:", e?.message);
        return [];
    }
};

const stripThinking = (text) =>
    (text || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();

const tryModel = async (model, messages) => {
    const response = await groq.chat.completions.create({
        model,
        temperature: 0.2,
        messages,
    });
    return stripThinking(response.choices?.[0]?.message?.content);
};

export const generateResponse = async (messages) => {
    const tried = new Set();
    let lastError;

    const attempt = async (candidates) => {
        for (const model of candidates) {
            if (tried.has(model)) continue;
            tried.add(model);
            try {
                const content = await tryModel(model, messages);
                if (workingModel !== model) {
                    console.log(`Groq: using model ${model}`);
                    workingModel = model;
                }
                return content;
            } catch (err) {
                lastError = err;
                if (workingModel === model) workingModel = null;
                if (isModelError(err) || isTransientError(err)) {
                    console.warn(`Groq model ${model} failed (${err?.status ?? "network"}): ${err?.message}`);
                    continue;
                }
                throw err; // auth / bad request: no point trying other models
            }
        }
        return undefined;
    };

    const first = [workingModel, ...PREFERRED_MODELS].filter(Boolean);
    let result = await attempt(first);
    if (result !== undefined) return result;

    // All known models failed: ask Groq what's currently available.
    result = await attempt(await discoverModels());
    if (result !== undefined) return result;

    console.error("Groq Error: all models failed", lastError);
    throw lastError || new Error("No Groq model available");
};
