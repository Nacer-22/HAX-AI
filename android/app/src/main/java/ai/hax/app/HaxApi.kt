package ai.hax.app

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSource
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import java.io.ByteArrayOutputStream

data class HaxUser(val id: String, val name: String, val email: String)
data class HaxMessage(val role: String, val content: String)
data class HaxConversation(val id: String, val title: String, val messages: List<HaxMessage>, val updatedAt: String = "")

class HaxApi(private val baseUrl: String, private val token: String) {
    private val http = OkHttpClient.Builder()
        .connectTimeout(25, TimeUnit.SECONDS)
        .readTimeout(180, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()

    private fun url(path: String) = baseUrl.trim().trimEnd('/') + path

    private fun request(path: String, method: String = "GET", body: okhttp3.RequestBody? = null, auth: Boolean = true): Request {
        val builder = Request.Builder().url(url(path)).header("Accept", "application/json")
        if (auth && token.isNotBlank()) builder.header("Authorization", "Bearer $token")
        when (method) {
            "POST" -> builder.post(body ?: ByteArray(0).toRequestBody(null))
            "PUT" -> builder.put(body ?: ByteArray(0).toRequestBody(null))
            "DELETE" -> builder.delete(body)
            else -> builder.get()
        }
        return builder.build()
    }

    private fun jsonBody(json: JSONObject) = json.toString().toRequestBody("application/json; charset=utf-8".toMediaType())

    private fun executeJson(req: Request): JSONObject {
        http.newCall(req).execute().use { response ->
            val raw = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val message = try { JSONObject(raw).optString("error", "HTTP ${response.code}") } catch (_: Exception) { "HTTP ${response.code}" }
                throw IllegalStateException(message)
            }
            return if (raw.isBlank()) JSONObject() else JSONObject(raw)
        }
    }

    fun login(email: String, password: String): Pair<String, HaxUser> = authResult(
        "/api/auth/login", JSONObject().put("email", email).put("password", password)
    )

    fun register(name: String, email: String, password: String): Pair<String, HaxUser> = authResult(
        "/api/auth/register", JSONObject().put("name", name).put("email", email).put("password", password)
    )

    private fun authResult(path: String, json: JSONObject): Pair<String, HaxUser> {
        val data = executeJson(request(path, "POST", jsonBody(json), auth = false))
        val user = data.getJSONObject("user")
        return data.getString("token") to HaxUser(user.getString("id"), user.getString("name"), user.getString("email"))
    }

    fun me(): HaxUser {
        val user = executeJson(request("/api/auth/me")).getJSONObject("user")
        return HaxUser(user.getString("id"), user.getString("name"), user.getString("email"))
    }

    fun conversations(): List<HaxConversation> {
        val array = executeJson(request("/api/conversations")).optJSONArray("conversations") ?: JSONArray()
        return (0 until array.length()).map { index ->
            val item = array.getJSONObject(index)
            val rawMessages = item.optJSONArray("messages") ?: JSONArray()
            val messages = (0 until rawMessages.length()).mapNotNull { mi ->
                val m = rawMessages.optJSONObject(mi) ?: return@mapNotNull null
                val role = m.optString("role")
                val text = m.optString("content")
                if (role in listOf("user", "assistant") && text.isNotBlank()) HaxMessage(role, text) else null
            }
            HaxConversation(item.getString("id"), item.optString("title", "محادثة جديدة"), messages, item.optString("updated_at"))
        }
    }

    fun saveConversation(id: String, title: String, messages: List<HaxMessage>) {
        val array = JSONArray()
        messages.takeLast(200).forEach { array.put(JSONObject().put("role", it.role).put("content", it.content)) }
        val body = JSONObject().put("title", title).put("messages", array)
        executeJson(request("/api/conversations/$id", "PUT", jsonBody(body)))
    }

    fun deleteConversation(id: String) {
        executeJson(request("/api/conversations/$id", "DELETE"))
    }

    fun chat(messages: List<HaxMessage>, fileContext: String, mode: String): String {
        val array = JSONArray()
        messages.takeLast(24).forEach { array.put(JSONObject().put("role", it.role).put("content", it.content)) }
        val body = JSONObject().put("messages", array)
            .put("fileContext", fileContext)
            .put("responseMode", mode)
            .toString()
            .toRequestBody("application/json; charset=utf-8".toMediaType())
        val req = request("/api/chat", "POST", body).newBuilder()
            .header("Content-Type", "application/json")
            .header("Accept", "text/event-stream")
            .build()
        http.newCall(req).execute().use { response ->
            if (!response.isSuccessful) {
                val raw = response.body?.string().orEmpty()
                val message = try { JSONObject(raw).optString("error", "HTTP ${response.code}") } catch (_: Exception) { "HTTP ${response.code}" }
                throw IllegalStateException(message)
            }
            val source: BufferedSource = response.body?.source() ?: throw IllegalStateException("الخادم لم يرسل محتوى.")
            val result = StringBuilder()
            while (!source.exhausted()) {
                val line = readSseLine(source) ?: continue
                if (!line.startsWith("data: ")) continue
                val data = line.removePrefix("data: ")
                if (data == "[DONE]") break
                val event = JSONObject(data)
                if (event.has("error")) throw IllegalStateException(event.optString("error"))
                if (event.has("delta")) result.append(event.optString("delta"))
            }
            return result.toString().ifBlank { "لم يصل رد من النموذج." }
        }
    }

    fun agent(messages: List<HaxMessage>, fileContext: String): Pair<String, List<String>> {
        val array = JSONArray()
        messages.takeLast(20).forEach { array.put(JSONObject().put("role", it.role).put("content", it.content)) }
        val body = JSONObject().put("messages", array).put("fileContext", fileContext)
        val data = executeJson(request("/api/agent", "POST", jsonBody(body)))
        val used = data.optJSONArray("toolsUsed") ?: JSONArray()
        return data.optString("text") to (0 until used.length()).map { used.optString(it) }
    }

    fun search(query: String): JSONObject =
        executeJson(request("/api/search", "POST", jsonBody(JSONObject().put("query", query))))

    fun upload(bytes: ByteArray, fileName: String, mime: String, question: String = "حلل هذا الملف بالتفصيل.") : String {
        val path = when {
            mime.startsWith("image/") -> "/api/media/image-analyze"
            mime.startsWith("video/") -> "/api/media/video-analyze"
            mime.startsWith("audio/") -> "/api/media/transcribe"
            else -> "/api/files/extract"
        }
        val builder = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("file", fileName, bytes.toRequestBody(mime.toMediaType()))
        if (path.contains("analyze")) builder.addFormDataPart("question", question)
        val request = Request.Builder().url(url(path))
            .header("Authorization", "Bearer $token")
            .post(builder.build()).build()
        val data = executeJson(request)
        return data.optString("text").ifBlank { data.optString("dataUrl").ifBlank { data.optString("url", "تم رفع الملف ومعالجته.") } }
    }


    fun createVideoGeneration(prompt: String, duration: Int, aspectRatio: String, resolution: String): JSONObject {
        val body = JSONObject()
            .put("prompt", prompt.take(5000))
            .put("duration", duration)
            .put("aspectRatio", aspectRatio)
            .put("resolution", resolution)
        return executeJson(request("/api/media/video-generate", "POST", jsonBody(body)))
    }

    fun videoGenerationStatus(requestId: String): JSONObject {
        require(requestId.matches(Regex("^[0-9a-fA-F-]{36}$"))) { "Invalid video request ID." }
        return executeJson(request("/api/media/video-generate/" + requestId))
    }

    fun generateImage(prompt: String): JSONObject =
        executeJson(request("/api/media/image-generate", "POST", jsonBody(JSONObject().put("prompt", prompt))))

    fun speak(text: String): ByteArray {
        val req = request("/api/media/speech", "POST", jsonBody(JSONObject().put("text", text.take(4000))))
        http.newCall(req).execute().use { response ->
            if (!response.isSuccessful) throw IllegalStateException("خدمة الصوت غير مفعلة.")
            return response.body?.bytes() ?: ByteArray(0)
        }
    }
}

private fun readSseLine(source: BufferedSource): String? {
    if (source.exhausted()) return null
    val output = ByteArrayOutputStream()
    while (!source.exhausted()) {
        val value = source.readByte().toInt() and 0xff
        if (value == 10) break
        if (value != 13) output.write(value)
    }
    return output.toString("UTF-8")
}
