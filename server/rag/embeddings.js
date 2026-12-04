import { Embeddings } from "@langchain/core/embeddings";
import { pipeline } from "@xenova/transformers";

// Runs the embedding model locally (ONNX, CPU) instead of calling the paid
// Hugging Face Inference API. The model (~34 MB, quantized) is downloaded once
// from the Hugging Face Hub on first use and cached; no API key or credits needed.
const MODEL = process.env.EMBEDDING_MODEL || "Xenova/bge-small-en-v1.5";
const BATCH_SIZE = 16;

let extractorPromise = null;

const getExtractor = () => {
    if (!extractorPromise) {
        extractorPromise = pipeline("feature-extraction", MODEL, { quantized: true }).catch((err) => {
            extractorPromise = null; // allow retry on next call
            throw err;
        });
    }
    return extractorPromise;
};

class LocalEmbeddings extends Embeddings {
    constructor() {
        super({});
    }

    async #embed(texts) {
        const extractor = await getExtractor();
        const vectors = [];
        for (let i = 0; i < texts.length; i += BATCH_SIZE) {
            const batch = texts.slice(i, i + BATCH_SIZE).map((t) => String(t ?? "").replace(/\s+/g, " ").trim());
            const output = await extractor(batch, { pooling: "cls", normalize: true });
            vectors.push(...output.tolist());
        }
        return vectors;
    }

    embedDocuments(texts) {
        return this.#embed(texts);
    }

    async embedQuery(text) {
        const [vector] = await this.#embed([text]);
        return vector;
    }
}

const embeddings = new LocalEmbeddings();

// Warm up in the background so the first upload/chat isn't slowed by the model download.
getExtractor().then(
    () => console.log(`Embeddings: local model ${MODEL} ready`),
    (err) => console.error("Embeddings: failed to load local model:", err?.message)
);

export default embeddings;
