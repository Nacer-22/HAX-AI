# HAX.ai — Render + Neon deployment

This branch removes the Railway deployment dependency. It contains a Render Blueprint for the Node API and uses Neon PostgreSQL for persistent accounts and conversation history.

## Important hosting behavior

The Blueprint uses Render's Free web-service tier for a zero-cost test deployment. Render Free services spin down after 15 minutes without traffic and can take about a minute to start again. The workspace directory is ephemeral, so files created by the coding agent are temporary on this tier. Use a paid always-on Render service and persistent/object storage before treating this as a production service.

Neon's Free PostgreSQL tier currently provides 1 GB storage and 100 compute-hours per project per month, and compute scales to zero after five minutes idle. The first database request after idle can take longer. Review current limits before relying on this for many users.

## Deploy

1. Create a Neon project and database. Copy the pooled PostgreSQL connection string (include SSL).
2. Import this repository into a separate GitHub repository: open https://github.com/new/import, use source URL `https://github.com/Nacer-22/HAX-AI.git`, choose owner `Nacer-22`, and name the new repository `HAX-AI-REBUILT`. Keep it private if you do not want the source public. Ensure the `render-rebuild` branch is included; the Render Blueprint points to that branch.
3. In Render, create a new Blueprint and connect the repository. Select the `render.yaml` Blueprint.
4. Render will prompt for `DATABASE_URL`, `ADMIN_EMAILS`, and provider credentials. Set:
   - `DATABASE_URL`: Neon pooled connection string.
   - `ADMIN_EMAILS`: the exact email address you will use to create your owner account in the app.
   - `LLM_BASE_URL` and `LLM_API_KEY`: an OpenAI-compatible endpoint that actually serves `LLM_MODEL`.
   - `FAL_KEY`: optional, only to enable Wan 2.7 video generation.
   - `TAVILY_API_KEY`: optional web search provider.
   - `VISION_BASE_URL`, `VISION_API_KEY`, `VISION_MODEL`: optional vision provider.
   - `MEDIA_API_KEY`: optional image generation / speech provider.
5. Deploy the service. Test `https://<your-render-service>.onrender.com/api/health`. The response must show `ok: true` and `modelConfigured: true`.
6. Open `https://<your-render-service>.onrender.com/admin`. Create your owner account first in the Android app using the email in `ADMIN_EMAILS`; then sign in to the admin page with that same account.

## Build the Android APK

Open GitHub Actions → **Build HAX.ai Android APK** → **Run workflow**. Enter the exact HTTPS Render URL (without a trailing slash) into the `server_url` input. Download the `HAX-ai-debug-apk` artifact when the workflow succeeds. The app has no server-address field and does not store any provider keys.

## Llama provider

The current Blueprint defaults to the exact Meta Llama 3 70B Instruct model identifier. This is not bundled or served by Render. It requires an OpenAI-compatible inference endpoint that still offers that exact model identifier; some providers have retired earlier Llama 3 endpoints, while dedicated hosting for the 70B model can be expensive. Verify the model ID and price in the provider's live catalogue before setting `LLM_MODEL`. Provider availability and charges depend on your provider account; this repository does not bundle an inference key.

## Security

- Never commit `.env`, API keys, database credentials or the JWT secret.
- Do not set a public access token as the admin password.
- Keep `ADMIN_EMAILS` restricted to the owner addresses.
- Use HTTPS for the Render service and a pooled Neon connection string.
- Review provider pricing and enable optional paid media tools only when needed.
