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
import android.webkit.JavascriptInterface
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
            }.toString()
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
