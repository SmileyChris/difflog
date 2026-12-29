# diff·log

[difflog.dev](https://difflog.dev) | [Developer Docs](https://smileychris.github.io/difflog/)

**diff·log** is a multi-page web application that generates personalized "diffs" for the developer ecosystem. It scans for updates in languages, frameworks, and tools you care about, using the AI provider of your choice to summarize what's changed since you last checked in.

![License](https://img.shields.io/badge/license-MIT-blue.svg)

## Features

- **Personalized Intelligence**: Generates a custom textual "diff" of the dev world based on your profile (languages, tools, interests).
- **Local-First**: All profile data and API keys are stored in your browser's local storage.
- **Client-Side Generation**: Connects directly from your browser to the providers you pick (Anthropic, OpenAI, Gemini, DeepSeek, Perplexity), using your own keys.
- **Sync (Optional)**: Optional Cloudflare D1 backend to sync profiles across devices.
- **CLI**: The same diffs in your terminal.

## Tech Stack

- **Runtime**: [Bun](https://bun.sh)
- **Frontend**: [SvelteKit](https://svelte.dev) with Svelte 5
- **Styling**: Vanilla CSS (Dark Theme)
- **Backend (Sync)**: Cloudflare Pages + D1

## Quick Start

1.  **Install dependencies**:

    ```bash
    bun install
    ```

2.  **Start development server**:

    ```bash
    bun run dev
    ```

    This starts the local server at `http://localhost:8788`.

3.  **Build for production**:
    ```bash
    bun run build
    ```
    Outputs to `.svelte-kit/cloudflare`.

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
