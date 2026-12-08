package dev.formpilot.helper;

/** The AI services the app can talk to (same list as the extension's src/shared/apis.ts). */
enum Api {
    ANTHROPIC("anthropic", "Claude (Anthropic)", false, "", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5", "claude-fable-5-2"),
    DEEPSEEK("deepseek", "DeepSeek", true, "https://api.deepseek.com", "deepseek-flash", "deepseek-v4-pro"),
    OPENAI("openai", "OpenAI", true, "https://api.openai.com/v1"),
    GEMINI("gemini", "Gemini (Google)", true, "https://generativelanguage.googleapis.com/v1beta/openai"),
    OPENROUTER("openrouter", "OpenRouter", true, "https://openrouter.ai/api/v1"),
    CUSTOM("custom", "Other (OpenAI format)", true, ""),
    CUSTOM_ANTHROPIC("custom-anthropic", "Other (Anthropic format)", false, "");

    final String id;
    final String label;
    /** OpenAI's request format; otherwise Anthropic's. */
    final boolean openAi;
    final String baseUrl;
    final String[] models;
    /** The user enters the address, and a key is optional. */
    final boolean custom;

    Api(String id, String label, boolean openAi, String baseUrl, String... models) {
        this.id = id;
        this.label = label;
        this.openAi = openAi;
        this.baseUrl = baseUrl;
        this.models = models;
        this.custom = id.startsWith("custom");
    }

    static Api of(String id) {
        for (Api a : values()) if (a.id.equals(id)) return a;
        return ANTHROPIC;
    }
}
