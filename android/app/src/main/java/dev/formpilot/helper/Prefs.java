package dev.formpilot.helper;

import android.content.Context;
import android.content.SharedPreferences;

/** Settings, stored privately on the device. */
final class Prefs {
    static final String[] EFFORTS = {"low", "medium", "high"};

    private final SharedPreferences sp;

    Prefs(Context context) {
        sp = context.getSharedPreferences("settings", Context.MODE_PRIVATE);
    }

    /** The AI service in use; each one has its own key, model and address. */
    Api api() {
        // Not chosen yet: DeepSeek, unless there is a Claude key from before other services existed.
        return Api.of(sp.getString("api", sp.getString("apiKey", "").isEmpty() ? Api.DEEPSEEK.id : Api.ANTHROPIC.id));
    }

    /** Where a service's value is stored. Claude's names predate the others. */
    static String name(Api api, String what) {
        return api == Api.ANTHROPIC ? what : what + "." + api.id;
    }

    String apiKey() {
        return sp.getString(name(api(), "apiKey"), "").trim();
    }

    /** Whether there is a key, or none is needed. */
    boolean ready() {
        return api().custom || !apiKey().isEmpty();
    }

    String model() {
        Api api = api();
        String model = sp.getString(name(api, "model"), "").trim();
        return model.isEmpty() && api.models.length > 0 ? api.models[0] : model;
    }

    String effort() {
        return sp.getString("effort", "medium");
    }

    /** Select the answer automatically when Socrative shows a new question. */
    boolean autoSocrative() {
        return sp.getBoolean("autoSocrative", true);
    }

    /** Fill a Google Forms page automatically when it appears. */
    boolean autoForms() {
        return sp.getBoolean("autoForms", false);
    }

    /** Let the AI look things up on the web (DeepSeek Flash). */
    boolean webSearch() {
        return sp.getBoolean("webSearch", true);
    }

    /** Whether the floating dot is shown. */
    boolean showDot() {
        return sp.getBoolean("showDot", true);
    }

    void listen(SharedPreferences.OnSharedPreferenceChangeListener listener) {
        sp.registerOnSharedPreferenceChangeListener(listener);
    }

    /** General mode: take over when no ordinary question is found, or a fill does not take. */
    boolean agent() {
        return sp.getBoolean("agent", true);
    }

    /** API address; for Claude, set only by the automated tests of debug builds. */
    String baseUrl() {
        Api api = api();
        String url = sp.getString(name(api, "baseUrl"), "").trim().replaceAll("/+$", "").replaceAll("/chat/completions$|/v1/messages$", "");
        return url.isEmpty() ? api.baseUrl : url;
    }

    void set(String key, boolean value) {
        sp.edit().putBoolean(key, value).apply();
    }

    void set(String key, String value) {
        sp.edit().putString(key, value).apply();
    }
}
