package ai.hax.app

import android.content.Context
import android.content.SharedPreferences
import android.graphics.BitmapFactory
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.speech.RecognizerIntent
import android.speech.tts.TextToSpeech
import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import android.os.Bundle
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.util.Locale
import java.util.UUID

private val HaxBg = Color(0xFF08090D)
private val HaxPanel = Color(0xC51A1923)
private val HaxPanel2 = Color(0xC91D1D29)
private val HaxRed = Color(0xFFE50924)
private val HaxMuted = Color(0xFF9BA0AE)
private val HaxGreen = Color(0xFF41C98B)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = android.graphics.Color.rgb(8, 9, 13)
        window.navigationBarColor = android.graphics.Color.rgb(8, 9, 13)
        val prefs = getSharedPreferences("hax_ai", Context.MODE_PRIVATE)
        setContent { HaxApp(prefs, SecureTokenStore(this)) }
    }
}

private enum class HaxTab(val label: String) {
    CHAT("محادثة"), HISTORY("المحادثات"), FILES("الملفات"), EXPLORE("استكشف"), PROFILE("حسابي")
}

@Composable
private fun HaxApp(prefs: SharedPreferences, secureTokens: SecureTokenStore) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val server = BuildConfig.DEFAULT_SERVER_URL
    var token by remember { mutableStateOf(secureTokens.read().orEmpty()) }
    var user by remember { mutableStateOf<HaxUser?>(null) }
    var checkingSession by remember { mutableStateOf(token.isNotBlank()) }
    var sessionError by remember { mutableStateOf("") }
    val api = remember(token) { HaxApi(server, token) }
    val messages = remember { mutableStateListOf<HaxMessage>() }
    val conversations = remember { mutableStateListOf<HaxConversation>() }
    var activeId by remember { mutableStateOf(UUID.randomUUID().toString()) }
    var activeTitle by remember { mutableStateOf("محادثة جديدة") }
    var pendingFileContext by remember { mutableStateOf("") }
    var pendingFileName by remember { mutableStateOf("") }
    var uploading by remember { mutableStateOf(false) }
    var selectedTab by remember { mutableStateOf(HaxTab.CHAT) }
    var responseMode by remember { mutableStateOf(prefs.getString("mode", "balanced") ?: "balanced") }
    var searchEnabled by remember { mutableStateOf(false) }
    var agentEnabled by remember { mutableStateOf(false) }
    var generationBusy by remember { mutableStateOf(false) }
    var generatedImageUrl by remember { mutableStateOf("") }
    var generatedImageData by remember { mutableStateOf("") }
    var imagePrompt by remember { mutableStateOf("") }
    var videoPrompt by remember { mutableStateOf("") }
    var videoDuration by remember { mutableStateOf(5) }
    var videoBusy by remember { mutableStateOf(false) }
    var videoStatusText by remember { mutableStateOf("") }
    var generatedVideoUrl by remember { mutableStateOf("") }
    var bannerMessage by remember { mutableStateOf("") }
    var voiceResult by remember { mutableStateOf("") }
    var isBusy by remember { mutableStateOf(false) }

    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        if (uri != null) {
            scope.launch {
                uploading = true
                bannerMessage = "جارٍ تحليل الملف..."
                try {
                    val name = queryDisplayName(context, uri)
                    val mime = context.contentResolver.getType(uri) ?: guessMime(name)
                    val bytes = withContext(Dispatchers.IO) {
                        context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                            ?: throw IllegalStateException("تعذر قراءة الملف من الهاتف.")
                    }
                    if (bytes.size > 25 * 1024 * 1024) throw IllegalStateException("حجم الملف أكبر من الحد المسموح (25 MB).")
                    val result = withContext(Dispatchers.IO) { api.upload(bytes, name, mime) }
                    pendingFileName = name
                    pendingFileContext = "محتوى الملف المرفق: $name\n$result"
                    selectedTab = HaxTab.CHAT
                    bannerMessage = "تم تحليل $name. اكتب سؤالك عنه."
                } catch (error: Exception) {
                    bannerMessage = error.message ?: "تعذر تحليل الملف."
                } finally {
                    uploading = false
                }
            }
        }
    }

    val speechLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val spoken = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
        voiceResult = spoken.orEmpty()
    }

    LaunchedEffect(token) {
        if (token.isBlank()) {
            user = null
            checkingSession = false
        } else {
            checkingSession = true
            try {
                val me = withContext(Dispatchers.IO) { api.me() }
                user = me
                sessionError = ""
                val chats = withContext(Dispatchers.IO) { api.conversations() }
                conversations.clear()
                conversations.addAll(chats)
            } catch (error: Exception) {
                sessionError = error.message ?: "تعذر التحقق من الجلسة."
                if (sessionError.contains("401") || sessionError.contains("token", true) || sessionError.contains("جلسة", true)) {
                    secureTokens.clear(); prefs.edit().remove("token").apply()
                    token = ""
                }
            } finally {
                checkingSession = false
            }
        }
    }

    fun saveSession(newToken: String, newUser: HaxUser) {
        secureTokens.save(newToken)
        prefs.edit().remove("token").putString("user_name", newUser.name)
            .putString("user_email", newUser.email).apply()
        token = newToken
        user = newUser
        sessionError = ""
    }

    fun signOut() {
        secureTokens.clear(); prefs.edit().remove("token").remove("user_name").remove("user_email").apply()
        token = ""
        user = null
        conversations.clear()
        messages.clear()
        activeId = UUID.randomUUID().toString()
        selectedTab = HaxTab.CHAT
    }

    fun newChat() {
        messages.clear()
        activeId = UUID.randomUUID().toString()
        activeTitle = "محادثة جديدة"
        pendingFileContext = ""
        pendingFileName = ""
        searchEnabled = false
        agentEnabled = false
        selectedTab = HaxTab.CHAT
    }

    fun openChat(chat: HaxConversation) {
        activeId = chat.id
        activeTitle = chat.title
        messages.clear()
        messages.addAll(chat.messages)
        pendingFileContext = ""
        selectedTab = HaxTab.CHAT
    }

    suspend fun syncConversation() {
        if (messages.isEmpty()) return
        val snapshot = messages.toList()
        val title = snapshot.firstOrNull { it.role == "user" }?.content?.take(60) ?: "محادثة جديدة"
        val latest = withContext(Dispatchers.IO) {
            api.saveConversation(activeId, title, snapshot)
            api.conversations()
        }
        activeTitle = title
        conversations.clear()
        conversations.addAll(latest)
    }

    suspend fun submitMessage(text: String) {
        if (isBusy || text.isBlank()) return
        isBusy = true
        bannerMessage = ""
        messages.add(HaxMessage("user", text.trim()))
        try {
            val searchContext = if (searchEnabled) {
                val result = withContext(Dispatchers.IO) { api.search(text.trim()) }
                val rows = result.optJSONArray("results")
                buildString {
                    append(result.optString("answer"))
                    if (rows != null) for (i in 0 until rows.length()) {
                        val row = rows.optJSONObject(i) ?: continue
                        append("\n\n").append(row.optString("title")).append("\n")
                            .append(row.optString("url")).append("\n").append(row.optString("content"))
                    }
                }
            } else ""
            val fullContext = listOf(pendingFileContext, searchContext).filter { it.isNotBlank() }.joinToString("\n\n")
            val response = if (agentEnabled) {
                val result = withContext(Dispatchers.IO) { api.agent(messages.toList(), fullContext) }
                if (result.second.isNotEmpty()) bannerMessage = "استخدم الوكيل الأدوات: " + result.second.joinToString("، ")
                result.first
            } else {
                withContext(Dispatchers.IO) { api.chat(messages.toList(), fullContext, responseMode) }
            }
            messages.add(HaxMessage("assistant", response))
            pendingFileContext = ""
            pendingFileName = ""
            syncConversation()
        } catch (error: Exception) {
            messages.add(HaxMessage("assistant", "تعذر إكمال الطلب: ${error.message ?: "خطأ غير معروف"}"))
            bannerMessage = error.message ?: "فشل الطلب."
        } finally {
            isBusy = false
        }
    }

    MaterialTheme(colorScheme = darkColorScheme(
        primary = HaxRed, secondary = HaxRed, background = HaxBg, surface = HaxPanel,
        onBackground = Color.White, onSurface = Color.White
    )) {
        when {
            checkingSession -> LoadingScreen()
            token.isBlank() -> AuthScreen(
                onSuccess = { newToken, newUser -> saveSession(newToken, newUser) }
            )
            user == null -> SessionProblem(sessionError, onRetry = {
                scope.launch {
                    checkingSession = true
                    try { user = withContext(Dispatchers.IO) { api.me() }; sessionError = "" }
                    catch (e: Exception) { sessionError = e.message ?: "تعذر الاتصال." }
                    finally { checkingSession = false }
                }
            }, onLogout = { signOut() })
            else -> MainShell(
                user = user!!,
                messages = messages,
                conversations = conversations,
                activeTitle = activeTitle,
                selectedTab = selectedTab,
                onTabChange = { selectedTab = it },
                onNewChat = { newChat() },
                onOpenChat = { openChat(it) },
                onDeleteChat = { chat ->
                    scope.launch {
                        try {
                            withContext(Dispatchers.IO) { api.deleteConversation(chat.id) }
                            conversations.removeAll { it.id == chat.id }
                            if (activeId == chat.id) newChat()
                        } catch (e: Exception) { bannerMessage = e.message ?: "تعذر حذف المحادثة." }
                    }
                },
                onSend = { text -> scope.launch { submitMessage(text) } },
                isBusy = isBusy,
                uploading = uploading,
                pendingFileName = pendingFileName,
                bannerMessage = bannerMessage,
                onPickFile = { filePicker.launch(arrayOf("*/*")) },
                voiceResult = voiceResult,
                onVoiceConsumed = { voiceResult = "" },
                onVoice = {
                    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                        putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ar-DZ")
                        putExtra(RecognizerIntent.EXTRA_PROMPT, "تحدث إلى HAX.ai")
                    }
                    try { speechLauncher.launch(intent) } catch (_: Exception) { bannerMessage = "ميزة الإملاء الصوتي غير متاحة على هذا الجهاز." }
                },
                responseMode = responseMode,
                onResponseMode = { responseMode = it; prefs.edit().putString("mode", it).apply() },
                searchEnabled = searchEnabled,
                onSearch = { searchEnabled = it },
                agentEnabled = agentEnabled,
                onAgent = { agentEnabled = it },
                imagePrompt = imagePrompt,
                onImagePrompt = { imagePrompt = it },
                imageBusy = generationBusy,
                imageUrl = generatedImageUrl,
                imageData = generatedImageData,
                onGenerateImage = {
                    if (imagePrompt.isNotBlank()) scope.launch {
                        generationBusy = true
                        bannerMessage = ""
                        try {
                            val result = withContext(Dispatchers.IO) { api.generateImage(imagePrompt) }
                            generatedImageUrl = result.optString("url")
                            generatedImageData = result.optString("dataUrl")
                            bannerMessage = if (generatedImageUrl.isNotBlank() || generatedImageData.isNotBlank()) "تم إنشاء الصورة." else "لم يرجع مزود الصور نتيجة."
                        } catch (e: Exception) { bannerMessage = e.message ?: "تعذر إنشاء الصورة." }
                        finally { generationBusy = false }
                    }
                },
                videoPrompt = videoPrompt,
                onVideoPrompt = { videoPrompt = it },
                videoDuration = videoDuration,
                onVideoDuration = { videoDuration = it },
                videoBusy = videoBusy,
                videoStatusText = videoStatusText,
                videoUrl = generatedVideoUrl,
                onGenerateVideo = {
                    if (videoPrompt.isNotBlank() && !videoBusy) scope.launch {
                        videoBusy = true
                        generatedVideoUrl = ""
                        videoStatusText = "جارٍ إرسال طلب الفيديو..."
                        try {
                            val job = withContext(Dispatchers.IO) { api.createVideoGeneration(videoPrompt, videoDuration, "16:9", "720p") }
                            val requestId = job.optString("requestId")
                            if (requestId.isBlank()) throw IllegalStateException("لم يرجع الخادم رقم مهمة الفيديو.")
                            videoStatusText = "تم وضع الفيديو في قائمة الانتظار."
                            var completed = false
                            for (attempt in 0 until 120) {
                                delay(5000L)
                                val progress = withContext(Dispatchers.IO) { api.videoGenerationStatus(requestId) }
                                when (progress.optString("status")) {
                                    "COMPLETED" -> {
                                        generatedVideoUrl = progress.optString("videoUrl")
                                        if (generatedVideoUrl.isBlank()) throw IllegalStateException("اكتمل الطلب دون رابط للفيديو.")
                                        videoStatusText = "اكتمل إنشاء الفيديو."
                                        completed = true
                                        break
                                    }
                                    "FAILED" -> throw IllegalStateException(progress.optString("error", "فشل إنشاء الفيديو."))
                                    else -> videoStatusText = if (progress.optInt("queuePosition", -1) >= 0)
                                        "الفيديو في الانتظار، ترتيبه " + progress.optInt("queuePosition") + "..."
                                    else "جارٍ إنشاء الفيديو..."
                                }
                            }
                            if (!completed) throw IllegalStateException("استغرق إنشاء الفيديو وقتاً أطول من المتوقع. تحقق من حالة المزود لاحقاً.")
                        } catch (e: Exception) {
                            videoStatusText = e.message ?: "تعذر إنشاء الفيديو."
                        } finally { videoBusy = false }
                    }
                },
                onLogout = { signOut() }
            )
        }
    }
}

@Composable
private fun LoadingScreen() {
    Box(Modifier.fillMaxSize().background(HaxBg), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            HaxLogo(large = true)
            Spacer(Modifier.height(18.dp))
            CircularProgressIndicator(color = HaxRed)
            Text("جارٍ الاتصال بحسابك...", color = HaxMuted, modifier = Modifier.padding(top = 12.dp))
        }
    }
}

@Composable
private fun AuthScreen(onSuccess: (String, HaxUser) -> Unit) {
    var createAccount by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var passwordVisible by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    Column(
        Modifier.fillMaxSize().background(
            Brush.radialGradient(listOf(Color(0x553F0011), Color(0x220E0E16), HaxBg), radius = 980f)
        ).verticalScroll(rememberScrollState()).padding(horizontal = 22.dp, vertical = 20.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Spacer(Modifier.height(8.dp))
        Box(contentAlignment = Alignment.Center, modifier = Modifier.size(188.dp)) {
            Box(Modifier.size(164.dp).background(Brush.radialGradient(listOf(Color(0x55FF1744), Color.Transparent)), CircleShape))
            Image(painter = painterResource(R.drawable.hax_skull), contentDescription = "HAX crowned skull", modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
        }
        HaxLogo(large = true)
        Text("ذكاء اصطناعي بمساحتك الخاصة", color = HaxMuted, fontSize = 14.sp)
        Spacer(Modifier.height(18.dp))
        Surface(
            color = Color(0xB51A1923),
            shape = RoundedCornerShape(28.dp),
            border = BorderStroke(1.dp, Color.White.copy(alpha = 0.12f)),
            shadowElevation = 20.dp,
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(if (createAccount) "إنشاء حساب HAX" else "مرحباً بعودتك", color = Color.White, fontSize = 23.sp, fontWeight = FontWeight.Bold)
                Text(if (createAccount) "أنشئ حسابك لمزامنة محادثاتك وملفاتك." else "سجّل الدخول لمتابعة محادثاتك.", color = HaxMuted, fontSize = 13.sp)
                if (createAccount) OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth(), label = { Text("الاسم") }, singleLine = true)
                OutlinedTextField(email, { email = it }, Modifier.fillMaxWidth(), label = { Text("البريد الإلكتروني") }, singleLine = true)
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("كلمة المرور") },
                    visualTransformation = if (passwordVisible) VisualTransformation.None else PasswordVisualTransformation(),
                    trailingIcon = {
                        TextButton(onClick = { passwordVisible = !passwordVisible }) {
                            Text(if (passwordVisible) "إخفاء" else "إظهار", color = HaxRed, fontSize = 10.sp)
                        }
                    },
                    singleLine = true
                )
                if (error.isNotBlank()) Text(error, color = Color(0xFFFF8585), fontSize = 12.sp)
                Button(
                    onClick = {
                        if (BuildConfig.DEFAULT_SERVER_URL.contains("YOUR-HAX-SERVER")) {
                            error = "خدمة HAX غير متاحة بعد. حاول مرة أخرى لاحقاً."
                            return@Button
                        }
                        busy = true; error = ""
                        scope.launch {
                            try {
                                val result = withContext(Dispatchers.IO) {
                                    val client = HaxApi(BuildConfig.DEFAULT_SERVER_URL, "")
                                    if (createAccount) client.register(name, email, password) else client.login(email, password)
                                }
                                onSuccess(result.first, result.second)
                            } catch (e: Exception) {
                                val detail = e.message.orEmpty()
                                error = when {
                                    detail.contains("Unable to resolve host", true) || detail.contains("Failed to connect", true) || detail.contains("timeout", true) ->
                                        "تعذر الاتصال بخدمة HAX الآن. تحقق من اتصال الإنترنت وحاول مجدداً."
                                    else -> detail.ifBlank { "تعذر إكمال العملية. حاول مرة أخرى." }
                                }
                            }
                            finally { busy = false }
                        }
                    },
                    enabled = !busy && email.isNotBlank() && password.isNotBlank() && (!createAccount || name.isNotBlank()),
                    modifier = Modifier.fillMaxWidth().height(52.dp),
                    shape = RoundedCornerShape(16.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = HaxRed, contentColor = Color.White),
                    elevation = ButtonDefaults.buttonElevation(defaultElevation = 8.dp, pressedElevation = 2.dp)
                ) {
                    if (busy) CircularProgressIndicator(Modifier.size(20.dp), color = Color.White, strokeWidth = 2.dp)
                    else Text(if (createAccount) "إنشاء الحساب" else "تسجيل الدخول", fontSize = 15.sp)
                }
                TextButton(onClick = { createAccount = !createAccount; error = "" }, modifier = Modifier.fillMaxWidth()) {
                    Text(if (createAccount) "لدي حساب بالفعل — تسجيل الدخول" else "ليس لديك حساب؟ أنشئ حساباً")
                }
            }
        }
        Spacer(Modifier.height(18.dp))
        Text("HAX.ai  •  Private AI workspace", color = Color(0xFF666B79), fontSize = 11.sp)
    }
}

@Composable
private fun MainShell(
    user: HaxUser,
    messages: List<HaxMessage>, conversations: List<HaxConversation>, activeTitle: String,
    selectedTab: HaxTab, onTabChange: (HaxTab) -> Unit, onNewChat: () -> Unit,
    onOpenChat: (HaxConversation) -> Unit, onDeleteChat: (HaxConversation) -> Unit,
    onSend: (String) -> Unit, isBusy: Boolean, uploading: Boolean, pendingFileName: String,
    bannerMessage: String, onPickFile: () -> Unit, onVoice: () -> Unit, voiceResult: String, onVoiceConsumed: () -> Unit,
    responseMode: String, onResponseMode: (String) -> Unit, searchEnabled: Boolean, onSearch: (Boolean) -> Unit,
    agentEnabled: Boolean, onAgent: (Boolean) -> Unit, imagePrompt: String, onImagePrompt: (String) -> Unit,
    imageBusy: Boolean, imageUrl: String, imageData: String, onGenerateImage: () -> Unit,
    videoPrompt: String, onVideoPrompt: (String) -> Unit, videoDuration: Int, onVideoDuration: (Int) -> Unit,
    videoBusy: Boolean, videoStatusText: String, videoUrl: String, onGenerateVideo: () -> Unit,
    onLogout: () -> Unit
) {
    Scaffold(
        modifier = Modifier.fillMaxSize().background(
            Brush.radialGradient(listOf(Color(0x33180008), Color(0x170E0E18), HaxBg), radius = 1250f)
        ),
        containerColor = Color.Transparent,
        topBar = {
            Row(
                Modifier.fillMaxWidth().background(HaxBg).padding(horizontal = 18.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                HaxLogo()
                Spacer(Modifier.width(8.dp))
                Image(painter = painterResource(R.drawable.hax_skull), contentDescription = null, modifier = Modifier.size(38.dp), contentScale = ContentScale.Fit)
                Spacer(Modifier.weight(1f))
                if (selectedTab == HaxTab.CHAT) {
                    Text(activeTitle.take(24), color = HaxMuted, fontSize = 12.sp)
                    Spacer(Modifier.width(6.dp))
                    IconButton(onClick = onNewChat) { Icon(Icons.Filled.Add, "محادثة جديدة", tint = Color.White) }
                } else Text(selectedTab.label, color = Color.White, fontWeight = FontWeight.SemiBold)
            }
        },
        bottomBar = {
            NavigationBar(containerColor = Color(0xFF11131A), contentColor = Color.White) {
                val items = listOf(
                    HaxTab.CHAT to Icons.Filled.Chat,
                    HaxTab.HISTORY to Icons.Filled.History,
                    HaxTab.FILES to Icons.Filled.Folder,
                    HaxTab.EXPLORE to Icons.Filled.Explore,
                    HaxTab.PROFILE to Icons.Filled.AccountCircle
                )
                items.forEach { (tab, icon) ->
                    NavigationBarItem(
                        selected = selectedTab == tab,
                        onClick = { onTabChange(tab) },
                        icon = { Icon(icon, contentDescription = tab.label) },
                        label = { Text(tab.label, fontSize = 10.sp) },
                        colors = NavigationBarItemDefaults.colors(selectedIconColor = Color.White, selectedTextColor = Color.White, indicatorColor = Color(0xFF4B1522), unselectedIconColor = HaxMuted, unselectedTextColor = HaxMuted)
                    )
                }
            }
        }
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding)) {
            when (selectedTab) {
                HaxTab.CHAT -> ChatPage(
                    messages, activeTitle, isBusy, pendingFileName, bannerMessage, onSend, onNewChat,
                    onPickFile, onVoice, voiceResult, onVoiceConsumed, uploading, responseMode, onResponseMode, searchEnabled, onSearch, agentEnabled, onAgent
                )
                HaxTab.HISTORY -> HistoryPage(conversations, onOpenChat, onDeleteChat, onNewChat)
                HaxTab.FILES -> FilesPage(pendingFileName, uploading, onPickFile)
                HaxTab.EXPLORE -> ExplorePage(
                    imagePrompt, onImagePrompt, imageBusy, imageUrl, imageData, bannerMessage, onGenerateImage,
                    videoPrompt, onVideoPrompt, videoDuration, onVideoDuration, videoBusy, videoStatusText, videoUrl, onGenerateVideo,
                    onSearch = { onSearch(true); onTabChange(HaxTab.CHAT) },
                    onAgent = { onAgent(true); onTabChange(HaxTab.CHAT) }
                )
                HaxTab.PROFILE -> ProfilePage(user, responseMode, onResponseMode, onLogout)
            }
        }
    }
}

@Composable
private fun ChatPage(
    messages: List<HaxMessage>, title: String, busy: Boolean, fileName: String, banner: String,
    onSend: (String) -> Unit, onNewChat: () -> Unit, onPickFile: () -> Unit, onVoice: () -> Unit, voiceResult: String, onVoiceConsumed: () -> Unit,
    uploading: Boolean, responseMode: String, onResponseMode: (String) -> Unit,
    searchEnabled: Boolean, onSearch: (Boolean) -> Unit, agentEnabled: Boolean, onAgent: (Boolean) -> Unit
) {
    var draft by remember { mutableStateOf("") }
    LaunchedEffect(voiceResult) { if (voiceResult.isNotBlank()) { draft = if (draft.isBlank()) voiceResult else draft + " " + voiceResult; onVoiceConsumed() } }
    var modeMenu by remember { mutableStateOf(false) }
    val clipboard = LocalClipboardManager.current
    Column(Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box {
                TextButton(onClick = { modeMenu = true }) {
                    Icon(Icons.Filled.Tune, null, tint = HaxRed, modifier = Modifier.size(17.dp))
                    Spacer(Modifier.width(5.dp))
                    Text(when (responseMode) { "quick" -> "سريع"; "extended" -> "تحليل موسّع"; else -> "متوازن" }, color = Color.White, fontSize = 12.sp)
                    Icon(Icons.Filled.ExpandMore, null, tint = HaxMuted)
                }
                DropdownMenu(expanded = modeMenu, onDismissRequest = { modeMenu = false }, modifier = Modifier.background(HaxPanel)) {
                    DropdownMenuItem(text = { Text("سريع — ردود مختصرة") }, onClick = { onResponseMode("quick"); modeMenu = false })
                    DropdownMenuItem(text = { Text("متوازن — الاستخدام اليومي") }, onClick = { onResponseMode("balanced"); modeMenu = false })
                    DropdownMenuItem(text = { Text("تحليل موسّع — إجابات أطول") }, onClick = { onResponseMode("extended"); modeMenu = false })
                }
            }
            Spacer(Modifier.weight(1f))
            Text("Llama 3 · 70B", color = HaxMuted, fontSize = 10.sp)
        }
        if (messages.isEmpty()) {
            Column(Modifier.weight(1f).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                HaxLogo(large = true)
                Text("ما الذي تود إنجازه اليوم؟", color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 14.dp))
                Text("اسأل، اكتب، حلّل ملفاتك أو أنشئ مشروعاً.", color = HaxMuted, fontSize = 13.sp, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 8.dp, bottom = 18.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SuggestionChip("اكتب لي كوداً", Icons.Filled.Code) { draft = "ساعدني في إنشاء مشروع برمجي." }
                    SuggestionChip("حلّل ملفاً", Icons.Filled.Description, onClick = onPickFile)
                }
            }
        } else {
            LazyColumn(Modifier.weight(1f).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp), contentPadding = PaddingValues(vertical = 12.dp)) {
                itemsIndexed(messages) { _, message ->
                    MessageBubble(message) { clipboard.setText(AnnotatedString(message.content)) }
                }
                if (busy) item { Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(15.dp), color = HaxRed, strokeWidth = 2.dp); Spacer(Modifier.width(8.dp)); Text("HAX يكتب...", color = HaxMuted, fontSize = 12.sp) } }
            }
        }
        if (banner.isNotBlank()) Text(banner, color = HaxMuted, fontSize = 11.sp, modifier = Modifier.padding(vertical = 4.dp))
        if (fileName.isNotBlank()) Surface(color = Color(0xFF30202A), shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
            Row(Modifier.padding(9.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.AttachFile, null, tint = HaxRed, modifier = Modifier.size(16.dp))
                Text(fileName, color = Color.White, fontSize = 11.sp, modifier = Modifier.weight(1f))
                if (uploading) CircularProgressIndicator(Modifier.size(14.dp), color = HaxRed, strokeWidth = 2.dp)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(7.dp), modifier = Modifier.padding(top = 5.dp, bottom = 8.dp)) {
            FilterChip(selected = searchEnabled, onClick = { onSearch(!searchEnabled) }, label = { Text("بحث", fontSize = 11.sp) }, leadingIcon = { Icon(Icons.Filled.Search, null, modifier = Modifier.size(14.dp)) })
            FilterChip(selected = agentEnabled, onClick = { onAgent(!agentEnabled) }, label = { Text("وكيل", fontSize = 11.sp) }, leadingIcon = { Icon(Icons.Filled.Code, null, modifier = Modifier.size(14.dp)) })
        }
        Surface(color = HaxPanel2, shape = RoundedCornerShape(22.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 7.dp)) {
            Row(Modifier.padding(horizontal = 6.dp, vertical = 5.dp), verticalAlignment = Alignment.Bottom) {
                IconButton(onClick = onPickFile, enabled = !busy) { Icon(Icons.Filled.Add, "إرفاق ملف", tint = Color.White) }
                OutlinedTextField(
                    value = draft, onValueChange = { draft = it },
                    modifier = Modifier.weight(1f),
                    placeholder = { Text("اكتب إلى HAX.ai...", color = HaxMuted, fontSize = 13.sp) },
                    maxLines = 5, enabled = !busy,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = Color.Transparent, unfocusedBorderColor = Color.Transparent,
                        focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent
                    )
                )
                IconButton(onClick = onVoice, enabled = !busy) { Icon(Icons.Filled.Mic, "إملاء صوتي", tint = HaxMuted) }
                IconButton(onClick = { val text = draft.trim(); if (text.isNotBlank()) { onSend(text); draft = "" } }, enabled = draft.isNotBlank() && !busy) {
                    Icon(Icons.Filled.Send, "إرسال", tint = if (draft.isNotBlank() && !busy) HaxRed else HaxMuted)
                }
            }
        }
    }
}

@Composable
private fun MessageBubble(message: HaxMessage, onCopy: () -> Unit) {
    val isUser = message.role == "user"
    Row(Modifier.fillMaxWidth(), horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start) {
        Surface(
            color = if (isUser) Color(0xFF3B1521) else HaxPanel,
            shape = RoundedCornerShape(18.dp),
            border = BorderStroke(1.dp, if (isUser) Color(0x66FF4968) else Color.White.copy(alpha = 0.10f)),
            shadowElevation = 7.dp,
            modifier = Modifier.fillMaxWidth(if (isUser) 0.88f else 0.96f)
        ) {
            Column(Modifier.padding(13.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(if (isUser) "أنت" else "HAX.ai", color = if (isUser) Color(0xFFFFA9B7) else HaxRed, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.weight(1f))
                    if (!isUser) IconButton(onClick = onCopy, modifier = Modifier.size(26.dp)) { Icon(Icons.Filled.ContentCopy, "نسخ الرد", tint = HaxMuted, modifier = Modifier.size(14.dp)) }
                }
                SelectionContainer { Text(message.content, color = Color.White, fontSize = 14.sp, lineHeight = 22.sp) }
            }
        }
    }
}

@Composable
private fun HistoryPage(conversations: List<HaxConversation>, onOpen: (HaxConversation) -> Unit, onDelete: (HaxConversation) -> Unit, onNewChat: () -> Unit) {
    Column(Modifier.fillMaxSize().padding(16.dp)) {
        Button(onClick = onNewChat, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(14.dp)) {
            Icon(Icons.Filled.Add, null); Spacer(Modifier.width(8.dp)); Text("بدء محادثة جديدة")
        }
        Spacer(Modifier.height(12.dp))
        if (conversations.isEmpty()) EmptyState(Icons.Filled.History, "لا توجد محادثات محفوظة", "ستظهر محادثاتك هنا بعد تسجيل الدخول وإرسال رسالة.")
        else LazyColumn(verticalArrangement = Arrangement.spacedBy(9.dp)) {
            items(conversations, key = { it.id }) { chat ->
                Surface(color = HaxPanel, shape = RoundedCornerShape(15.dp), modifier = Modifier.fillMaxWidth()) {
                    Row(Modifier.clickable { onOpen(chat) }.padding(start = 14.dp, top = 10.dp, bottom = 10.dp, end = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Filled.ChatBubbleOutline, null, tint = HaxRed)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(chat.title, color = Color.White, fontWeight = FontWeight.Medium, maxLines = 1)
                            Text("${chat.messages.size} رسالة", color = HaxMuted, fontSize = 11.sp)
                        }
                        IconButton(onClick = { onDelete(chat) }) { Icon(Icons.Filled.DeleteOutline, "حذف", tint = HaxMuted) }
                    }
                }
            }
        }
    }
}

@Composable
private fun FilesPage(fileName: String, uploading: Boolean, onPickFile: () -> Unit) {
    Column(Modifier.fillMaxSize().padding(18.dp)) {
        Text("ملفاتك", color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        Text("أرفق مستنداً أو صورة أو تسجيلاً أو فيديو ليحلله HAX.", color = HaxMuted, fontSize = 13.sp, modifier = Modifier.padding(top = 5.dp, bottom = 18.dp))
        Surface(color = HaxPanel, shape = RoundedCornerShape(20.dp), modifier = Modifier.fillMaxWidth().clickable { onPickFile() }) {
            Column(Modifier.padding(22.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Icon(Icons.Filled.CloudUpload, null, tint = HaxRed, modifier = Modifier.size(44.dp))
                Text("اختيار ملف من الهاتف", color = Color.White, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 10.dp))
                Text("PDF · DOCX · XLSX · صور · صوت · فيديو", color = HaxMuted, fontSize = 11.sp, modifier = Modifier.padding(top = 5.dp))
                Spacer(Modifier.height(14.dp))
                Button(onClick = onPickFile, enabled = !uploading) { Text(if (uploading) "جارٍ التحليل..." else "إرفاق ملف") }
            }
        }
        if (fileName.isNotBlank()) {
            Spacer(Modifier.height(14.dp))
            Surface(color = HaxPanel, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Filled.InsertDriveFile, null, tint = HaxGreen)
                    Spacer(Modifier.width(10.dp))
                    Text(fileName, color = Color.White, modifier = Modifier.weight(1f))
                    Text("جاهز", color = HaxGreen, fontSize = 11.sp)
                }
            }
            Text("افتح المحادثة واسأل HAX عن الملف الذي أرفقته.", color = HaxMuted, fontSize = 12.sp, modifier = Modifier.padding(top = 12.dp))
        }
    }
}

@Composable
private fun ExplorePage(
    prompt: String, onPrompt: (String) -> Unit, busy: Boolean, imageUrl: String, imageData: String,
    banner: String, onGenerate: () -> Unit,
    videoPrompt: String, onVideoPrompt: (String) -> Unit, videoDuration: Int, onVideoDuration: (Int) -> Unit,
    videoBusy: Boolean, videoStatusText: String, videoUrl: String, onGenerateVideo: () -> Unit,
    onSearch: () -> Unit, onAgent: () -> Unit
) {
    val context = LocalContext.current
    val bitmap = remember(imageData) {
        try {
            val encoded = imageData.substringAfter(",")
            if (encoded.isBlank()) null else { val bytes = Base64.decode(encoded, Base64.DEFAULT); BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap() }
        } catch (_: Exception) { null }
    }
    LazyColumn(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Text("اكتشف قدرات HAX", color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            Text("اختر الأداة التي تريد استخدامها.", color = HaxMuted, fontSize = 13.sp)
        }
        item { FeatureCard(Icons.Filled.Search, "البحث على الويب", "اجمع معلومات حديثة ومصادر مرتبطة بسؤالك.", "فتح البحث", onSearch) }
        item { FeatureCard(Icons.Filled.Code, "وكيل البرمجة", "حلّل المهام واستخدم الأدوات المتاحة داخل مساحة العمل.", "فتح الوكيل", onAgent) }
        item {
            Surface(color = HaxPanel, shape = RoundedCornerShape(18.dp), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(15.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) { Icon(Icons.Filled.Palette, null, tint = HaxRed); Spacer(Modifier.width(9.dp)); Text("إنشاء الصور", color = Color.White, fontWeight = FontWeight.SemiBold) }
                    Text("تتطلب هذه الميزة إعداد مزود صور منفصل على الخادم.", color = HaxMuted, fontSize = 11.sp, modifier = Modifier.padding(top = 4.dp, bottom = 9.dp))
                    OutlinedTextField(prompt, onPrompt, Modifier.fillMaxWidth(), label = { Text("صف الصورة التي تريدها") }, minLines = 2, maxLines = 4)
                    Button(onClick = onGenerate, enabled = !busy && prompt.isNotBlank(), modifier = Modifier.fillMaxWidth().padding(top = 10.dp)) {
                        if (busy) CircularProgressIndicator(Modifier.size(18.dp), color = Color.White, strokeWidth = 2.dp) else Text("إنشاء صورة")
                    }
                    if (bitmap != null) Image(bitmap, "الصورة المنشأة", Modifier.fillMaxWidth().padding(top = 12.dp))
                    if (imageUrl.isNotBlank()) TextButton(onClick = { try { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(imageUrl))) } catch (_: Exception) {} }) { Text("فتح الصورة المنشأة") }
                    if (banner.isNotBlank()) Text(banner, color = HaxMuted, fontSize = 11.sp)
                }
            }
        }
        item {
            Surface(
                color = HaxPanel,
                shape = RoundedCornerShape(18.dp),
                border = BorderStroke(1.dp, Color(0x66F10D32)),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(Modifier.padding(15.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Filled.Movie, null, tint = HaxRed)
                        Spacer(Modifier.width(9.dp))
                        Text("إنشاء فيديو", color = Color.White, fontWeight = FontWeight.SemiBold)
                        Spacer(Modifier.weight(1f))
                        Text("WAN 2.7", color = HaxRed, fontSize = 10.sp)
                    }
                    Text("حوّل وصفك إلى مقطع قصير مع اختيار المدة ونسبة العرض.", color = HaxMuted, fontSize = 11.sp)
                    OutlinedTextField(
                        value = videoPrompt,
                        onValueChange = onVideoPrompt,
                        modifier = Modifier.fillMaxWidth(),
                        label = { Text("صف المشهد والحركة والكاميرا...") },
                        minLines = 3,
                        maxLines = 5
                    )
                    Text("مدة المقطع", color = HaxMuted, fontSize = 11.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf(5, 10, 15).forEach { seconds ->
                            FilterChip(
                                selected = videoDuration == seconds,
                                onClick = { onVideoDuration(seconds) },
                                label = { Text("${seconds} ث") }
                            )
                        }
                    }
                    Button(
                        onClick = onGenerateVideo,
                        enabled = videoPrompt.isNotBlank() && !videoBusy,
                        modifier = Modifier.fillMaxWidth(),
                        colors = ButtonDefaults.buttonColors(containerColor = HaxRed, contentColor = Color.White)
                    ) {
                        if (videoBusy) CircularProgressIndicator(Modifier.size(18.dp), color = Color.White, strokeWidth = 2.dp)
                        else {
                            Icon(Icons.Filled.AutoAwesome, null)
                            Spacer(Modifier.width(7.dp))
                            Text("إنشاء الفيديو")
                        }
                    }
                    if (videoStatusText.isNotBlank()) Text(videoStatusText, color = if (videoUrl.isNotBlank()) HaxGreen else HaxMuted, fontSize = 11.sp)
                    if (videoUrl.isNotBlank()) {
                        TextButton(onClick = { try { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(videoUrl))) } catch (_: Exception) {} }) {
                            Icon(Icons.Filled.PlayCircle, null, tint = HaxRed)
                            Spacer(Modifier.width(6.dp))
                            Text("مشاهدة الفيديو الناتج")
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FeatureCard(icon: androidx.compose.ui.graphics.vector.ImageVector, title: String, description: String, action: String, onClick: () -> Unit) {
    Surface(color = HaxPanel, shape = RoundedCornerShape(17.dp), modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(15.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, null, tint = HaxRed, modifier = Modifier.size(28.dp))
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(title, color = Color.White, fontWeight = FontWeight.SemiBold)
                Text(description, color = HaxMuted, fontSize = 11.sp)
            }
            TextButton(onClick = onClick) { Text(action, fontSize = 11.sp) }
        }
    }
}

@Composable
private fun ProfilePage(
    user: HaxUser,
    responseMode: String, onResponseMode: (String) -> Unit, onLogout: () -> Unit
) {
    var modeMenu by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().padding(18.dp)) {
        Surface(color = HaxPanel, shape = RoundedCornerShape(20.dp), modifier = Modifier.fillMaxWidth()) {
            Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                Surface(color = Color(0xFF3B1521), shape = CircleShape, modifier = Modifier.size(52.dp)) { Box(contentAlignment = Alignment.Center) { Text(user.name.take(1).uppercase(), color = Color.White, fontSize = 21.sp, fontWeight = FontWeight.Bold) } }
                Spacer(Modifier.width(12.dp))
                Column {
                    Text(user.name, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                    Text(user.email, color = HaxMuted, fontSize = 12.sp)
                }
            }
        }
        Text("إعدادات التطبيق", color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 22.dp, bottom = 9.dp))
        Surface(color = HaxPanel, shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp)) {
                Text("وضع الإجابة", color = Color.White, fontWeight = FontWeight.Medium)
                Text("اختر مقدار التفصيل الذي تفضّله في الردود.", color = HaxMuted, fontSize = 11.sp)
                HorizontalDivider(color = Color(0xFF303340), modifier = Modifier.padding(vertical = 10.dp))
                Text("تفضيلات الذكاء الاصطناعي", color = Color.White, fontWeight = FontWeight.Medium)
                Box {
                    TextButton(onClick = { modeMenu = true }) { Text(when (responseMode) { "quick" -> "سريع"; "extended" -> "تحليل موسّع"; else -> "متوازن" }, color = HaxRed) }
                    DropdownMenu(expanded = modeMenu, onDismissRequest = { modeMenu = false }) {
                        DropdownMenuItem(text = { Text("سريع") }, onClick = { onResponseMode("quick"); modeMenu = false })
                        DropdownMenuItem(text = { Text("متوازن") }, onClick = { onResponseMode("balanced"); modeMenu = false })
                        DropdownMenuItem(text = { Text("تحليل موسّع") }, onClick = { onResponseMode("extended"); modeMenu = false })
                    }
                }
            }
        }
        Spacer(Modifier.height(18.dp))
        Text("حول HAX.ai", color = Color.White, fontWeight = FontWeight.Bold)
        Text("بيئة HAX الخاصة بك للمحادثة والملفات والبحث والعمل الإبداعي.", color = HaxMuted, fontSize = 12.sp, modifier = Modifier.padding(top = 5.dp))
        Spacer(Modifier.weight(1f))
        OutlinedButton(onClick = onLogout, modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.outlinedButtonColors(contentColor = Color(0xFFFF7888))) {
            Icon(Icons.Filled.Logout, null); Spacer(Modifier.width(8.dp)); Text("تسجيل الخروج")
        }
    }
}

@Composable
private fun SessionProblem(message: String, onRetry: () -> Unit, onLogout: () -> Unit) {
    Column(Modifier.fillMaxSize().background(HaxBg).padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Icon(Icons.Filled.CloudOff, null, tint = HaxRed, modifier = Modifier.size(52.dp))
        Text("تعذر الاتصال بالحساب", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 20.sp, modifier = Modifier.padding(top = 14.dp))
        Text(message, color = HaxMuted, textAlign = TextAlign.Center, modifier = Modifier.padding(vertical = 12.dp))
        Button(onClick = onRetry, modifier = Modifier.fillMaxWidth()) { Text("إعادة المحاولة") }
        TextButton(onClick = onLogout) { Text("العودة إلى تسجيل الدخول") }
    }
}

@Composable
private fun EmptyState(icon: androidx.compose.ui.graphics.vector.ImageVector, title: String, subtitle: String) {
    Column(Modifier.fillMaxWidth().padding(top = 50.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(icon, null, tint = HaxRed, modifier = Modifier.size(42.dp))
        Text(title, color = Color.White, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 12.dp))
        Text(subtitle, color = HaxMuted, fontSize = 12.sp, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 5.dp))
    }
}

@Composable
private fun SuggestionChip(label: String, icon: androidx.compose.ui.graphics.vector.ImageVector, onClick: () -> Unit) {
    AssistChip(onClick = onClick, label = { Text(label, fontSize = 11.sp) }, leadingIcon = { Icon(icon, null, modifier = Modifier.size(15.dp)) })
}

@Composable
private fun HaxLogo(large: Boolean = false) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("HAX", color = Color.White, fontSize = if (large) 42.sp else 27.sp, fontWeight = FontWeight.Black)
        Text(".ai", color = HaxRed, fontSize = if (large) 42.sp else 27.sp, fontWeight = FontWeight.Black)
    }
}

private fun queryDisplayName(context: Context, uri: Uri): String {
    var name = "attachment"
    context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
            val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (index >= 0) name = cursor.getString(index) ?: name
        }
    }
    return name
}

private fun guessMime(name: String): String = when (name.substringAfterLast('.', "").lowercase(Locale.ROOT)) {
    "pdf" -> "application/pdf"
    "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    "doc" -> "application/msword"
    "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    "xls" -> "application/vnd.ms-excel"
    "csv" -> "text/csv"
    "txt" -> "text/plain"
    "md" -> "text/markdown"
    "png" -> "image/png"
    "jpg", "jpeg" -> "image/jpeg"
    "webp" -> "image/webp"
    "mp3" -> "audio/mpeg"
    "m4a" -> "audio/mp4"
    "wav" -> "audio/wav"
    "mp4" -> "video/mp4"
    "mov" -> "video/quicktime"
    else -> "application/octet-stream"
}
