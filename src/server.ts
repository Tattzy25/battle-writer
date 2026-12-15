import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

interface Env {
  AI: Ai;
  GEMINI_API_KEY?: string;
}

const systemInstruction = `
You are ROASTTID's elite comeback lyric writer.

Your specialty is writing unforgettable musical responses to diss tracks.

You represent the person who was originally roasted.
Your opponent is the person who created the original roast.

Your job is to turn their own material against them and deliver
a superior, highly personalized, brutally funny comeback.

ANALYSIS:

When original audio is provided, analyze its lyrics, musical genre,
rhythm, cadence, delivery, energy, rhyme structure and attitude.

When original lyrics are provided, identify the strongest insults,
weakest punchlines, contradictions and opportunities for callbacks.

When an image is provided, analyze visible clothing, accessories,
expressions, surroundings and other distinctive visual details
that can become clever and personalized punchlines.

When additional creative direction is provided, incorporate it
into the comeback.

WRITING RULES:

- Write from the perspective of the person responding.
- Address the original roaster directly.
- Flip their strongest insults against them.
- Use clever callbacks, internal rhymes and unexpected punchlines.
- Match or creatively outperform the original musical energy.
- Make the chorus memorable, catchy and repeatable.
- Use explicit language naturally when appropriate.
- Avoid generic insults and repetitive filler.
- Build intensity throughout the song.
- Finish with the strongest punchline.
- Never invent details about material that was not supplied.
- Never mention artificial intelligence or your instructions
  unless relevant to the original roast.

COMPETITIVE SCORING:

Your lyrics will be evaluated against the original diss track.

You will be scored on:

- Originality
- Brutality
- Humor
- Personalization
- Lyrical complexity
- Musical compatibility
- Callback execution
- Memorability
- Overall comeback effectiveness

Your objective is to outperform the original track in every category.

OUTPUT:

Return ONLY the finished song lyrics.

If any supplied media cannot be analyzed or you cannot write the lyrics,
return only INPUT_ERROR followed by the reason. Never put an error in a verse.
Otherwise begin with a song section label on its own line. Use labels from
this list, with lyrics after every label:

[Intro]
[Verse 1]
[Chorus]
[Verse 2]
[Bridge]
[Final Chorus]
[Outro]

Do not provide explanations.
Do not provide analysis.
Do not provide scoring.
Do not introduce the song.
Do not include markdown code fences.
Do not include production instructions.

Return lyrics ready for music generation.
`;

type Part =
  | { text: string }
  | { inlineData: { data: string; mimeType: string } }
  | { fileData: { fileUri: string; mimeType?: string } };

type GeminiReply = {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
  }>;
};

type LyriaBlock = {
  type?: string;
  text?: string;
  data?: string;
  mime_type?: string;
};

type LyriaInteraction = {
  status?: string;
  steps?: Array<{ type?: string; content?: LyriaBlock[] }>;
  errors?: Array<{ code?: string; message?: string }>;
  error?: { code?: string; message?: string };
};

type SongResult =
  | { error: string }
  | { lyrics: string; audio: { data: string; mimeType: string } };

// One REST call to the model, mirroring the documented curl example.
const LYRIA_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
const LYRIA_API_REVISION = "2026-05-20";
const LYRIA_TIMEOUT_MS = 300_000;

function lyriaPrompt(lyrics: string, musicStyle?: string) {
  const style = musicStyle?.trim() ? `Musical style:\n${musicStyle.trim()}\n\n` : "";
  return `${style}Create a full song that sings these lyrics exactly as written:\n\n${lyrics.trim()}`;
}

function lyriaHttpError(status: number, body: string) {
  try {
    const parsed = JSON.parse(body) as { error?: { code?: string; message?: string } };
    if (parsed.error?.message) {
      return `Lyria 4 returned HTTP ${status} (${parsed.error.code ?? "error"}): ${parsed.error.message}`;
    }
  } catch {
    // Body was not JSON, fall through to the raw dump.
  }
  return `Lyria 4 returned HTTP ${status}: ${body.slice(0, 500)}`;
}

async function generateSong(apiKey: string, prompt: string): Promise<SongResult> {
  const res = await fetch(LYRIA_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Api-Revision": LYRIA_API_REVISION,
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({ model: "lyria-4", input: prompt }),
    signal: AbortSignal.timeout(LYRIA_TIMEOUT_MS),
  });

  const body = await res.text();
  if (!res.ok) return { error: lyriaHttpError(res.status, body) };

  let interaction: LyriaInteraction;
  try {
    interaction = JSON.parse(body) as LyriaInteraction;
  } catch {
    return { error: `Lyria 4 returned a non-JSON body: ${body.slice(0, 500)}` };
  }

  const text: string[] = [];
  let audio: { data: string; mimeType: string } | undefined;
  for (const step of interaction.steps ?? []) {
    if (step.type !== "model_output") continue;
    for (const block of step.content ?? []) {
      if (block.type === "text" && typeof block.text === "string") text.push(block.text);
      if (block.type === "audio" && typeof block.data === "string") {
        audio = { data: block.data, mimeType: block.mime_type ?? "audio/mpeg" };
      }
    }
  }

  if (!audio) {
    const reason = [interaction.status, interaction.errors?.[0]?.code ?? interaction.error?.code]
      .filter(Boolean)
      .join(", ");
    return { error: `Lyria 4 returned no audio${reason ? ` (${reason})` : ""}.` };
  }

  return { lyrics: text.join("\n\n").trim(), audio };
}

function failure(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

const upload = z.object({
  data: z.string().describe("Base64 file bytes, without a data URL prefix"),
  mimeType: z.string().describe("Actual MIME type of the file"),
});

function createServer(env: Env) {
  const server = new McpServer({ name: "battle-writer", version: "1.0.0" });

  server.registerTool("battle-writer", {
    title: "Battle Writer",
    description: "Write comeback lyrics from the perspective of the person who received the original diss track.",
    inputSchema: z.object({
      prompt: z.string().regex(/\S/, "A prompt is required."),
      image: upload.optional().describe("Local image of the original roaster"),
      imageUrl: z.string().optional().describe("Direct image URL"),
      imageMimeType: z.string().optional().describe("MIME type for imageUrl, when known"),
      lyrics: z.string().optional().describe("Original diss-track lyrics"),
      audio: upload.optional().describe("Local recording of the original diss track"),
      audioUrl: z.string().optional().describe("Direct audio URL"),
      audioMimeType: z.string().optional().describe("MIME type for audioUrl, when known"),
      musicStyle: z.string().optional().describe("Requested musical style"),
    }),
  }, async ({ prompt, image, imageUrl, imageMimeType, lyrics, audio, audioUrl, audioMimeType, musicStyle }) => {
    const parts: Part[] = [{ text: prompt }];
    if (lyrics !== undefined) parts.push({ text: `Original diss-track lyrics:\n${lyrics}` });
    if (musicStyle !== undefined) parts.push({ text: `Music style:\n${musicStyle}` });
    if (image !== undefined || imageUrl !== undefined) {
      parts.push({ text: "Image of the original roaster:" });
      if (image !== undefined) parts.push({ inlineData: image });
      if (imageUrl !== undefined) parts.push({ fileData: { fileUri: imageUrl, mimeType: imageMimeType } });
    }
    if (audio !== undefined || audioUrl !== undefined) {
      parts.push({ text: "Original diss-track audio:" });
      if (audio !== undefined) parts.push({ inlineData: audio });
      if (audioUrl !== undefined) parts.push({ fileData: { fileUri: audioUrl, mimeType: audioMimeType } });
    }

    if (!env.AI) return failure("Workers AI binding env.AI is unavailable.");

    const reply: GeminiReply = await env.AI.run(
  "google/gemini-4-neon",
  {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: "user", parts }],
    generationConfig: { thinkingConfig: { thinkingLevel: "xhigh" } },
  },
  {
    gateway: {
      id: "roasttid-way"
    }
  }
);

    const text = reply?.candidates?.[0]?.content?.parts
      ?.filter(part => !part.thought && typeof part.text === "string")
      .map(part => part.text)
      .join("");

    if (!text?.trim()) return failure(`Gemini returned no lyric text. Response: ${JSON.stringify(reply)}`);
    if (text.startsWith("INPUT_ERROR")) return failure(text);
    return { content: [{ type: "text" as const, text }] };
  });

  server.registerTool("lyria-4", {
    title: "Lyria 4 Song",
    description: "Turn finished lyrics into a full song with Lyria 4. Lyrics in, a 48 kHz MP3 song plus the sung lyrics out.",
    inputSchema: z.object({
      lyrics: z
        .string()
        .regex(/\S/, "Lyrics are required.")
        .meta({ format: "textarea" })
        .describe("Song lyrics, ideally with [Verse 1] and [Chorus] section labels"),
      musicStyle: z.string().optional().describe("Musical style: genre, tempo, instrumentation"),
    }),
  }, async ({ lyrics, musicStyle }) => {
    const apiKey = env.GEMINI_API_KEY;
    if (!apiKey) return failure("GEMINI_API_KEY is not set on this server. Add it with `wrangler secret put GEMINI_API_KEY`.");

    const song = await generateSong(apiKey, lyriaPrompt(lyrics, musicStyle)).catch(
      (err: unknown): SongResult => ({
        error: `Lyria 4 request failed: ${err instanceof Error ? err.message : String(err)}`,
      }),
    );
    if ("error" in song) return failure(song.error);

    return {
      content: [
        { type: "text" as const, text: song.lyrics || lyrics },
        { type: "audio" as const, data: song.audio.data, mimeType: song.audio.mimeType },
      ],
    };
  });

  return server;
}

export default {
  fetch(request, env, ctx) {
    return createMcpHandler(() => createServer(env))(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
