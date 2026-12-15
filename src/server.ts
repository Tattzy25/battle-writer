import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

interface Env {
  AI: Ai;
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

  return server;
}

export default {
  fetch(request, env, ctx) {
    return createMcpHandler(() => createServer(env))(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
