# HAX.ai

**HAX.ai** is an independent AI workspace that can connect to an OpenAI-compatible hosted or self-hosted model endpoint. The deployed configuration can use Meta Llama 3.3 70B Instruct through OpenRouter. It is written as a modular web application: the language model handles text; optional specialist services add vision, transcription, speech, image generation, and web search.

> This repository does not contain model weights or API credentials. A 70B model needs substantial GPU infrastructure or a paid hosted inference endpoint.

## What is included

- Responsive Arabic/English-ready chat interface with streamed responses and local conversation history.
- OpenAI-compatible LLM gateway. The deployed OpenRouter example model is `meta-llama/llama-3.3-70b-instruct`; model IDs are provider-specific.
- Document extraction for PDF, DOCX, XLSX, XLS, CSV, TXT, MD, JSON, HTML, XML and LOG.
- Optional image understanding via a separately configured vision model.
- Optional video frame sampling with FFmpeg (up to 12 frames, one every 8 seconds).
- Optional audio transcription, text-to-speech and image generation through a media provider.
- Optional web search through Tavily.
- A constrained coding agent with calculator, web search and file tools confined to `WORKSPACE_DIR`.
- API access-token protection, request limits, upload limits, security headers, and Docker support.

## Important model facts

This project is configured for **the original Llama 3 70B Instruct**, not Llama 3.1, 3.2 or 3.3.

The original Llama 3 70B Instruct is a text-only model with an 8K context window. It does not natively understand images, audio or video. The media features in HAX.ai use separate providers and will remain disabled until those providers are configured.

The original model is now an older deployment target. Amazon Bedrock lists Llama 3 70B Instruct as **Legacy** with a scheduled end-of-life date of **30 March 2027**; new customers may not be able to start using a legacy model, and availability differs by provider and region. Check your provider's model lifecycle before paying for an endpoint. A dedicated Hugging Face Inference Endpoint is one currently listed deployment path, but its displayed example hardware pricing is about **US$10/hour** and can change. That cost is not included in this repository.

Useful references:
- Meta model page: https://huggingface.co/meta-llama/Meta-Llama-3-70B-Instruct
- Meta Llama model overview: https://dev.meta.ai/llama/models/llama-3
- Amazon Bedrock model lifecycle: https://docs.aws.amazon.com/bedrock/latest/userguide/model-lifecycle-legacy.html
- Hugging Face endpoint deployment: https://endpoints.huggingface.co/new/meta-llama/Meta-Llama-3-70B-Instruct

## Requirements

- Node.js 22 or newer.
- An OpenAI-compatible inference endpoint running the exact Llama 3 70B Instruct checkpoint.
- A provider API key for that endpoint.
- Optional provider keys for the additional features listed below.

## Accounts and synchronized history

The Android client includes sign-up and sign-in. To enable real accounts and cloud-saved conversations, provision a PostgreSQL database and set both `DATABASE_URL` and a random `JWT_SECRET` (at least 32 characters) on the server. The account service creates its tables at startup; the matching SQL is in `server/migrations/001_accounts.sql`. Passwords are stored as bcrypt hashes and API sessions are signed JWTs. Do not reuse the model provider key as an account token.

The optional `APP_ACCESS_TOKEN` remains available for the existing web client and legacy single-access deployments. For a public chat-only deployment, set `ALLOW_GUEST_CHAT=true`; this does not expose admin, file, search, or media APIs. Android account sessions use their own JWT and do not need the legacy shared token.

The Android app has quick, balanced and extended response presets. These adjust answer length/temperature; they do not claim to switch Llama 3 into a separate hidden-reasoning model. The video studio can queue Wan 2.7 text-to-video jobs through fal when `FAL_KEY` is set. Generation is usage-billed by the provider; keep the key server-side and review provider pricing before enabling it.

## Run locally

1. Clone this repository.
2. Install dependencies:

   `npm install`

3. Copy `.env.example` to `.env`.
4. Set the core values:

   `LLM_BASE_URL` — the endpoint URL ending in `/v1`  
   `LLM_API_KEY` — the endpoint's secret key  
   `LLM_MODEL` — the exact model ID served by your endpoint

   Example model ID: `meta-llama/Meta-Llama-3-70B-Instruct`.

5. For account registration and cloud-synced conversations, set `DATABASE_URL` and a strong random `JWT_SECRET`. Optionally set `APP_ACCESS_TOKEN` for the existing web client.
6. Start HAX.ai:

   `npm start`

7. Open `http://localhost:3000`.

For development with automatic restart, use `npm run dev`.

## Admin dashboard

The private admin page is served at `/admin`. Register a normal HAX account from the Android app, then add its exact email address to the server's comma-separated `ADMIN_EMAILS` variable. The admin API checks the signed account token and this server-side allowlist; the browser never receives an admin secret. The page lists registered users, account creation dates, conversation counts and last activity. It never returns password hashes.

## Android app

The native Android client is under `android/`. It includes account sign-up/sign-in, cloud conversation history, a chat screen, quick/balanced/extended response-length presets, document/media upload, web search, a coding-agent mode, image-generation UI, and account/server settings. Features that need optional services remain unavailable until their server providers are configured.

To build a debug APK:
1. Open the repository's **Actions** tab.
2. Open **Build HAX.ai Android APK** and choose **Run workflow**, or push a change under `android/`.
3. Wait for the workflow to finish successfully.
4. Download the artifact named `HAX-ai-debug-apk`, extract it, and install `app-debug.apk` on Android.
5. On the sign-in screen, enter your deployed HTTPS HAX.ai server address. Create an account once PostgreSQL and `JWT_SECRET` have been configured.

The Android app does not contain the Llama provider key. It only receives a short-lived-to-medium-lived account JWT from the HAX server. A release APK should later be signed with a private Android signing key before public distribution.

## Configure a model endpoint

HAX.ai uses the OpenAI Chat Completions format, so it can connect to a compatible hosted or self-hosted inference server.

For Hugging Face Inference Endpoints, deploy the gated Meta model using a compatible serving container (for example, a vLLM setup exposing the OpenAI-compatible API). Set the endpoint's URL and token in `LLM_BASE_URL` and `LLM_API_KEY`. The final `LLM_MODEL` value must match the model name reported by that endpoint; verify it from the provider's models endpoint or deployment instructions.

A local or private NVIDIA NIM/vLLM deployment can also be used when it serves the model and exposes the compatible API. The exact original Llama 3 NIM artifact may have its own support lifecycle; verify that before deploying it.

**There is no bundled free unlimited Llama 3 70B endpoint.** The 70B weights are not run by the small Node server in this repository.

## Optional services

Set only the variables for capabilities you intend to enable.

| Capability | Required environment |
|---|---|
| Web search | `TAVILY_API_KEY` |
| Image understanding | `VISION_BASE_URL`, `VISION_API_KEY`, `VISION_MODEL` |
| Audio transcription | `MEDIA_API_KEY`, optionally `MEDIA_BASE_URL`, `TRANSCRIPTION_MODEL` |
| Text-to-speech | `MEDIA_API_KEY`, optionally `TTS_MODEL` |
| Image generation | `MEDIA_API_KEY`, optionally `IMAGE_MODEL` |
| Video analysis | Vision variables plus FFmpeg (included through `ffmpeg-static`) |

The image model must accept image inputs in the OpenAI-compatible chat format. The media provider must support the audio and image endpoints used by the selected feature. A key for one provider does not automatically grant access to every feature.

### Video limitations

Video analysis extracts at most 12 still frames at roughly 8-second intervals, scales them down, and sends them to the configured vision model. It does **not** analyze every frame and does **not** transcribe the video's audio track. Use the audio upload/transcription feature separately for speech.

### Coding agent limitations

The coding agent uses provider function calling. Some Llama 3 serving configurations do not expose tool calls; in that case, standard chat continues to work and the agent endpoint reports that tools are unavailable. Workspace tools only read and write text files below `WORKSPACE_DIR`. The application intentionally does not expose arbitrary shell execution.

## Deployment

### Render + Neon (Railway-free deployment)

1. Create a Neon PostgreSQL project and copy its pooled connection string.
2. Import this branch into a new GitHub repository or connect the repository to Render.
3. In Render, create a Blueprint using `render.yaml`.
4. Set `DATABASE_URL` to the Neon connection string, `ADMIN_EMAILS` to your owner email, and configure `LLM_BASE_URL` and `LLM_API_KEY` for the selected Llama 3 model provider.
5. Render generates `JWT_SECRET` automatically from the Blueprint.
6. Deploy and verify `/api/health`; it must report `modelConfigured: true`.
7. Register an account in the Android app using the email in `ADMIN_EMAILS`, then open `/admin` and log in with that account.
8. Run **Build HAX.ai Android APK** manually and enter the deployed HTTPS server URL in `server_url`. The resulting APK is compiled with that address; no server URL field is shown in the app.

The default Blueprint uses Render Free for testing. Free services sleep after 15 minutes without traffic and can take about a minute to wake. The workspace is ephemeral, so coding-agent files are temporary. For production, use an always-on paid service and persistent/object storage. Neon Free storage/compute quotas and scale-to-zero behavior also apply. Never put credentials in the Git repository.

### Other hosts

Use Node 22+ and run `npm install` followed by `npm start`. Configure the platform to expose the port in `PORT`. In production, HAX.ai refuses to start without `APP_ACCESS_TOKEN`.

## Security and privacy

- Never commit `.env`, access tokens, model keys, or provider secrets.
- Provider keys stay on the server and are never returned to browser JavaScript.
- In production, private `/api` routes require an account JWT or `APP_ACCESS_TOKEN`. Optional `ALLOW_GUEST_CHAT=true` permits only anonymous chat requests, limited to 8 per minute per IP; admin, search, file, and media routes remain protected.
- Use HTTPS and a long random access token on public deployments.
- File uploads are size-limited and processed in memory; temporary video frames are deleted after analysis.
- Chat history is stored in the visitor's browser local storage, not in a central database.
- The coding workspace is intentionally constrained, but you should still deploy it only in an environment you control.

## Health check

`GET /api/health` returns whether the core model and optional services are configured. It never returns secret values.

## License

The HAX.ai application code is released under the MIT License. Meta Llama weights are **not** included and remain subject to Meta's Llama 3 Community License and acceptable-use terms.