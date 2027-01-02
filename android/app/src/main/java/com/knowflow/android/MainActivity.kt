package com.knowflow.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.speech.RecognizerIntent
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCameraUri: Uri? = null
    private var pendingWebPermission: PermissionRequest? = null
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    private val prefs by lazy { getSharedPreferences("knowflow_android", Context.MODE_PRIVATE) }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = filePathCallback ?: return@registerForActivityResult
        filePathCallback = null

        val uris = when {
            result.resultCode != RESULT_OK -> null
            result.data?.data != null -> arrayOf(result.data!!.data!!)
            result.data?.clipData != null -> {
                val clip = result.data!!.clipData!!
                Array(clip.itemCount) { i -> clip.getItemAt(i).uri }
            }
            pendingCameraUri != null -> arrayOf(pendingCameraUri!!)
            else -> null
        }
        callback.onReceiveValue(uris)
        pendingCameraUri = null
    }

    private val cameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (!granted) {
            Toast.makeText(this, "未授予相机权限，将从相册选择照片。", Toast.LENGTH_SHORT).show()
        }
    }

    private val audioPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val pending = pendingWebPermission
        pendingWebPermission = null
        if (pending != null) {
            if (granted) {
                val allowed = pending.resources.filter {
                    it == PermissionRequest.RESOURCE_AUDIO_CAPTURE ||
                        (it == PermissionRequest.RESOURCE_VIDEO_CAPTURE && hasPermission(Manifest.permission.CAMERA))
                }.toTypedArray()
                if (allowed.isNotEmpty()) pending.grant(allowed) else pending.deny()
            } else {
                pending.deny()
                Toast.makeText(this, "未授予麦克风权限，无法使用语音输入。", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private val voiceInputLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode != RESULT_OK) return@registerForActivityResult
        val matches = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
        val spoken = matches?.firstOrNull()?.trim().orEmpty()
        if (spoken.isNotEmpty()) {
            val payload = JSONObject().put("text", spoken).put("source", "android-native").toString()
            webView.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('knowflow:native-voice',{detail:$payload}));",
                null
            )
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        webView = WebView(this)
        setContentView(webView)

        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.allowFileAccess = false
        settings.cacheMode = if (isOnline()) WebSettings.LOAD_DEFAULT else WebSettings.LOAD_CACHE_ELSE_NETWORK
        settings.mediaPlaybackRequiresUserGesture = false

        webView.addJavascriptInterface(KnowFlowBridge(), "KnowFlowAndroid")
        webView.webViewClient = object : WebViewClient() {
            override fun onReceivedError(
                view: WebView,
                errorCode: Int,
                description: String?,
                failingUrl: String?
            ) {
                if (!isOnline()) {
                    view.settings.cacheMode = WebSettings.LOAD_CACHE_ELSE_NETWORK
                }
            }
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams
            ): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback
                launchCaptureOrPicker(params)
                return true
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    if (!isTrustedServerOrigin(request.origin)) {
                        request.deny()
                        return@runOnUiThread
                    }
                    val wanted = request.resources.filter {
                        it == PermissionRequest.RESOURCE_AUDIO_CAPTURE ||
                            it == PermissionRequest.RESOURCE_VIDEO_CAPTURE
                    }.toTypedArray()
                    if (wanted.isEmpty()) {
                        request.deny()
                        return@runOnUiThread
                    }
                    val needsAudio = wanted.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                    if (needsAudio && !hasPermission(Manifest.permission.RECORD_AUDIO)) {
                        pendingWebPermission?.deny()
                        pendingWebPermission = request
                        audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                        return@runOnUiThread
                    }
                    request.grant(wanted)
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    finish()
                }
            }
        })

        registerNetworkObserver()
        loadMobileEntry()
    }

    private fun serverBaseUrl(): String {
        val saved = prefs.getString("server_url", null)?.trim().orEmpty()
        return (if (saved.isNotEmpty()) saved else BuildConfig.DEFAULT_SERVER_URL).trimEnd('/')
    }

    private fun loadMobileEntry() {
        webView.loadUrl("${serverBaseUrl()}/mobile")
    }

    private fun launchCaptureOrPicker(params: WebChromeClient.FileChooserParams) {
        val contentIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = params.acceptTypes.firstOrNull()?.takeIf { it.isNotBlank() } ?: "*/*"
        }

        val initialIntents = mutableListOf<Intent>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            val photoFile = File(cacheDir, "capture_${System.currentTimeMillis()}.jpg")
            val photoUri = FileProvider.getUriForFile(this, "${BuildConfig.APPLICATION_ID}.fileprovider", photoFile)
            pendingCameraUri = photoUri
            val cameraIntent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, photoUri)
            }
            initialIntents.add(cameraIntent)
        } else {
            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }

        val chooser = Intent(Intent.ACTION_CHOOSER).apply {
            putExtra(Intent.EXTRA_INTENT, contentIntent)
            putExtra(Intent.EXTRA_TITLE, "拍摄板书或选择学习资料")
            if (initialIntents.isNotEmpty()) {
                putExtra(Intent.EXTRA_INITIAL_INTENTS, initialIntents.toTypedArray())
            }
        }
        fileChooserLauncher.launch(chooser)
    }

    private fun hasPermission(permission: String): Boolean {
        return ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED
    }

    private fun isTrustedServerOrigin(origin: Uri?): Boolean {
        if (origin == null) return false
        val expected = runCatching { Uri.parse(serverBaseUrl()) }.getOrNull() ?: return false
        val sameScheme = origin.scheme.equals(expected.scheme, ignoreCase = true)
        val sameHost = origin.host.equals(expected.host, ignoreCase = true)
        val samePort = origin.port == expected.port
        return sameScheme && sameHost && samePort
    }

    private fun hasNativeSpeechRecognizer(): Boolean {
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        return intent.resolveActivity(packageManager) != null
    }

    private fun isOnline(): Boolean {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val net = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(net) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    private fun registerNetworkObserver() {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        connectivityManager = cm
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                runOnUiThread {
                    webView.settings.cacheMode = WebSettings.LOAD_DEFAULT
                    webView.evaluateJavascript("window.dispatchEvent(new Event('online'));", null)
                }
            }
            override fun onLost(network: Network) {
                runOnUiThread {
                    webView.settings.cacheMode = WebSettings.LOAD_CACHE_ELSE_NETWORK
                    webView.evaluateJavascript("window.dispatchEvent(new Event('offline'));", null)
                }
            }
        }
        networkCallback = cb
        cm.registerDefaultNetworkCallback(cb)
    }

    override fun onDestroy() {
        pendingWebPermission?.deny()
        pendingWebPermission = null
        networkCallback?.let { runCatching { connectivityManager?.unregisterNetworkCallback(it) } }
        super.onDestroy()
    }

    inner class KnowFlowBridge {
        @JavascriptInterface
        fun getDeviceInfo(): String {
            return JSONObject().apply {
                put("platform", "android")
                put("manufacturer", Build.MANUFACTURER)
                put("model", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
                put("sdkInt", Build.VERSION.SDK_INT)
                put("serverUrl", serverBaseUrl())
                put("online", isOnline())
                put("nativeVoice", hasNativeSpeechRecognizer())
                put("audioPermission", hasPermission(Manifest.permission.RECORD_AUDIO))
            }.toString()
        }

        @JavascriptInterface
        fun hasNativeVoice(): Boolean = hasNativeSpeechRecognizer()

        @JavascriptInterface
        fun startVoiceInput(lang: String?) {
            val locale = lang?.trim().takeIf { !it.isNullOrEmpty() } ?: "zh-CN"
            runOnUiThread {
                val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale)
                    putExtra(RecognizerIntent.EXTRA_PROMPT, "请说出你的学习问题或课堂便签")
                }
                if (intent.resolveActivity(packageManager) == null) {
                    Toast.makeText(this@MainActivity, "当前设备未安装系统语音识别服务，请使用键盘输入。", Toast.LENGTH_SHORT).show()
                    return@runOnUiThread
                }
                runCatching { voiceInputLauncher.launch(intent) }.onFailure {
                    Toast.makeText(this@MainActivity, "无法启动系统语音识别。", Toast.LENGTH_SHORT).show()
                }
            }
        }

        @JavascriptInterface
        fun setServerUrl(url: String) {
            val clean = url.trim().trimEnd('/')
            if (clean.startsWith("http://") || clean.startsWith("https://")) {
                prefs.edit().putString("server_url", clean).apply()
                runOnUiThread { loadMobileEntry() }
            }
        }

        @JavascriptInterface
        fun openServerConfig() {
            runOnUiThread {
                val input = EditText(this@MainActivity).apply {
                    setText(serverBaseUrl())
                    hint = "例如：http://192.168.1.8:8787"
                }
                AlertDialog.Builder(this@MainActivity)
                    .setTitle("配置 KnowFlow 桌面端地址")
                    .setView(input)
                    .setPositiveButton("连接") { _, _ ->
                        setServerUrl(input.text.toString())
                    }
                    .setNegativeButton("取消", null)
                    .show()
            }
        }
    }
}
