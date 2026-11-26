import express from "express";
import multer from "multer";

const app = express();

// Configuration from environment
const LLM_API_URL = process.env.LLM_API_URL || "http://localhost:1234/v1";
const LLM_API_KEY = process.env.LLM_API_KEY || "lm-studio";
const LLM_MODEL = process.env.LLM_MODEL || "gpt-4o-mini";
// A stalled provider must not leave the user staring at a spinner.
const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS) || 45000;

class LlmTimeoutError extends Error {}

/** POST to the LLM with a timeout; throws LlmTimeoutError if it stalls. */
async function llmFetch(body) {
  try {
    return await fetch(`${LLM_API_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${LLM_API_KEY}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
    });
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new LlmTimeoutError(`LLM request timed out after ${LLM_TIMEOUT_MS}ms`);
    }
    throw error;
  }
}

/** Map an analysis failure to a status + user-facing message. */
function analysisErrorResponse(res, error, fallbackMessage) {
  if (error instanceof LlmTimeoutError) {
    return res.status(504).json({
      error: "The scan took too long. Please try again.",
    });
  }
  return res.status(500).json({ error: fallbackMessage });
}

const SYSTEM_PROMPT = `You are a nutrition label analyzer. Extract ALL nutrition facts from the provided image.

Return ONLY valid JSON with this structure:
{
  "servingSize": { "value": number, "unit": "g" | "ml" | "piece" | "bar" | "cup" | "tbsp" },
  "calories": { "value": number, "unit": "kcal" },
  "totalFat": { "value": number, "unit": "g" },
  "carbohydrates": { "value": number, "unit": "g" },
  "protein": { "value": number, "unit": "g" },
  "fiber": { "value": number, "unit": "g" },
  "sugars": { "value": number, "unit": "g" },
  "cholesterol": { "value": number, "unit": "mg" },
  "sodium": { "value": number, "unit": "mg" }
}

Extract ALL fields. Fiber is often listed as "Dietary Fiber". Sugars may be listed as "Total Sugars". Look carefully for sodium - it's usually in mg.
Only omit a field if it is truly not present on the label.
Return ONLY the JSON object, no markdown or explanation.`;

async function analyzeWithVisionAPI(imageBuffer, mimeType) {
  const base64Image = imageBuffer.toString("base64");
  const dataUrl = `data:${mimeType};base64,${base64Image}`;

  const response = await llmFetch({
    model: LLM_MODEL,
    messages: [
      {
        role: "system",
        content: SYSTEM_PROMPT,
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "Extract the nutrition facts from this food label image.",
          },
          {
            type: "image_url",
            image_url: { url: dataUrl },
          },
        ],
      },
    ],
    max_tokens: 1000,
    temperature: 0.1,
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`LLM API error: ${response.status} - ${error}`);
  }

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;

  if (!content) {
    console.error("LLM response:", JSON.stringify(data, null, 2));
    throw new Error("No response content from LLM");
  }

  // Parse JSON from response (handle potential markdown code blocks)
  let jsonStr = content.trim();
  if (jsonStr.startsWith("```")) {
    jsonStr = jsonStr.replace(/```json?\n?/g, "").replace(/```$/g, "").trim();
  }

  return JSON.parse(jsonStr);
}

const MEAL_SYSTEM_PROMPT = `You are a meal nutrition estimator. The image shows a plate or meal of prepared food (NOT a nutrition label).

Identify each distinct food item on the plate, estimate its portion size, and estimate its macros. Then provide a combined total for the whole meal.

Return ONLY valid JSON with this structure:
{
  "items": [
    {
      "name": "string (e.g. 'Grilled chicken breast')",
      "servingSize": { "value": number, "unit": "g" | "ml" | "serving" },
      "calories": { "value": number, "unit": "kcal" },
      "totalFat": { "value": number, "unit": "g" },
      "carbohydrates": { "value": number, "unit": "g" },
      "protein": { "value": number, "unit": "g" },
      "fiber": { "value": number, "unit": "g" },
      "sugars": { "value": number, "unit": "g" },
      "sodium": { "value": number, "unit": "mg" }
    }
  ],
  "total": {
    "servingSize": { "value": number, "unit": "serving" },
    "calories": { "value": number, "unit": "kcal" },
    "totalFat": { "value": number, "unit": "g" },
    "carbohydrates": { "value": number, "unit": "g" },
    "protein": { "value": number, "unit": "g" },
    "fiber": { "value": number, "unit": "g" },
    "sugars": { "value": number, "unit": "g" },
    "sodium": { "value": number, "unit": "mg" }
  }
}

Estimate realistic portion sizes from visual cues. The "total" MUST equal the sum of the item macros. Use "serving" as the total serving unit with value 1.
Return ONLY the JSON object, no markdown or explanation.`;

async function analyzeMealWithVisionAPI(imageBuffer, mimeType) {
  const base64Image = imageBuffer.toString("base64");
  const dataUrl = `data:${mimeType};base64,${base64Image}`;

  const response = await llmFetch({
    model: LLM_MODEL,
    messages: [
      { role: "system", content: MEAL_SYSTEM_PROMPT },
      {
        role: "user",
        content: [
          { type: "text", text: "Identify the foods on this plate and estimate the macros." },
          { type: "image_url", image_url: { url: dataUrl } },
        ],
      },
    ],
    max_tokens: 1500,
    temperature: 0.2,
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`LLM API error: ${response.status} - ${error}`);
  }

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;

  if (!content) {
    console.error("LLM response:", JSON.stringify(data, null, 2));
    throw new Error("No response content from LLM");
  }

  let jsonStr = content.trim();
  if (jsonStr.startsWith("```")) {
    jsonStr = jsonStr.replace(/```json?\n?/g, "").replace(/```$/g, "").trim();
  }

  return JSON.parse(jsonStr);
}

function initializeServer() {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
  });

  app.get("/version", (req, res) => {
    return res.json({ version: process.env["npm_package_version"] });
  });

  app.post("/analyze-nutrition", upload.single("image"), async (req, res) => {
    const requestId = Date.now().toString(36);
    const timerLabel = `Request ${requestId}`;
    const logTimings = process.env.LOG_TIMINGS === "true";

    try {
      if (!req.file) {
        return res.status(400).json({ error: "No image file uploaded" });
      }

      if (logTimings) console.time(timerLabel);

      const result = await analyzeWithVisionAPI(req.file.buffer, req.file.mimetype);

      if (logTimings) console.timeEnd(timerLabel);

      res.json(result);
    } catch (error) {
      if (logTimings) console.timeEnd(timerLabel);
      console.error(error);
      analysisErrorResponse(res, error, "An error occurred during analysis");
    }
  });

  app.post("/analyze-meal", upload.single("image"), async (req, res) => {
    const requestId = Date.now().toString(36);
    const timerLabel = `Meal request ${requestId}`;
    const logTimings = process.env.LOG_TIMINGS === "true";

    try {
      if (!req.file) {
        return res.status(400).json({ error: "No image file uploaded" });
      }

      if (logTimings) console.time(timerLabel);

      const result = await analyzeMealWithVisionAPI(req.file.buffer, req.file.mimetype);

      if (logTimings) console.timeEnd(timerLabel);

      res.json(result);
    } catch (error) {
      if (logTimings) console.timeEnd(timerLabel);
      console.error(error);
      analysisErrorResponse(res, error, "An error occurred during meal analysis");
    }
  });

  // Upload errors (e.g. image over the size limit) as JSON, not Express's HTML.
  // deno-lint-ignore no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
      const status = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
      return res.status(status).json({
        error: status === 413
          ? "That image is too large. Please try a smaller photo."
          : "Invalid image upload.",
      });
    }
    console.error(err);
    return res.status(500).json({ error: "Unexpected server error" });
  });

  const PORT = process.env.API_PORT || 3000;
  // Loopback only by default: this API has no auth, so exposing it would let
  // anyone spend our LLM credits and bypass the web app's plan gating. Set
  // API_HOST=0.0.0.0 only if it must be reachable from another machine.
  const HOST = process.env.API_HOST || "127.0.0.1";
  app.listen(PORT, HOST, () => {
    console.log(`Server listening on ${HOST}:${PORT}`);
    console.log(`Using LLM API: ${LLM_API_URL} with model: ${LLM_MODEL}`);
  });
}

initializeServer();
