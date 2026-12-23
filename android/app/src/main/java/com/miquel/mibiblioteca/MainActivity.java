package com.miquel.mibiblioteca;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import java.io.File;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

public class MainActivity extends AppCompatActivity {

    private static final String APP_URL = "https://miquelangelribas.github.io/mi-biblioteca/";
    private static final int FILE_CHOOSER_REQ = 1001;
    private static final int AUDIO_PERM_REQ = 1002;
    private static final int STORAGE_PERM_REQ = 1003;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private PermissionRequest pendingWebPermission;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.addJavascriptInterface(new BigmeBridgeInterface(), "BigmeNative");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String host = uri.getHost() != null ? uri.getHost() : "";
                if (host.endsWith("github.io")) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    return true;
                } catch (Exception e) {
                    return false;
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.RECORD_AUDIO)
                            == PackageManager.PERMISSION_GRANTED) {
                        request.grant(request.getResources());
                    } else {
                        pendingWebPermission = request;
                        ActivityCompat.requestPermissions(
                                MainActivity.this,
                                new String[]{Manifest.permission.RECORD_AUDIO},
                                AUDIO_PERM_REQ
                        );
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params
            ) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                try {
                    startActivityForResult(intent, FILE_CHOOSER_REQ);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
            }
        });

        webView.loadUrl(APP_URL);
    }

    private class BigmeBridgeInterface {
        @JavascriptInterface
        public boolean isNativeApp() {
            return true;
        }

        @JavascriptInterface
        public void openInReadEra(final String title, final String author, final String fallbackDriveUrl) {
            runOnUiThread(() -> handleOpenInReadEra(title, author, fallbackDriveUrl));
        }
    }

    private boolean hasStoragePermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return Environment.isExternalStorageManager();
        }
        return ContextCompat.checkSelfPermission(this, Manifest.permission.READ_EXTERNAL_STORAGE)
                == PackageManager.PERMISSION_GRANTED;
    }

    private void requestStoragePermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                intent.setData(Uri.parse("package:" + getPackageName()));
                startActivity(intent);
            } catch (Exception e) {
                startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
            }
            Toast.makeText(this, "Activa el permiso de acceso a archivos para abrir libros en ReadEra", Toast.LENGTH_LONG).show();
        } else {
            ActivityCompat.requestPermissions(
                    this,
                    new String[]{Manifest.permission.READ_EXTERNAL_STORAGE},
                    STORAGE_PERM_REQ
            );
        }
    }

    private void handleOpenInReadEra(String title, String author, String fallbackDriveUrl) {
        if (!hasStoragePermission()) {
            requestStoragePermission();
            return;
        }

        File rootExt = Environment.getExternalStorageDirectory();
        List<File> searchRoots = new ArrayList<>();
        searchRoots.add(new File(rootExt, "Books"));
        searchRoots.add(new File(rootExt, "Download"));

        File bestMatch = findBestBookFile(searchRoots, title, author);
        if (bestMatch == null) {
            Toast.makeText(this, "No encontrado en /Books del Bigme. Abriendo Google Drive...", Toast.LENGTH_LONG).show();
            if (fallbackDriveUrl != null && !fallbackDriveUrl.trim().isEmpty()) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(fallbackDriveUrl)));
                } catch (Exception ignored) {}
            }
            return;
        }

        Uri contentUri = FileProvider.getUriForFile(
                this,
                getPackageName() + ".fileprovider",
                bestMatch
        );

        String lowerName = bestMatch.getName().toLowerCase(Locale.ROOT);
        String mime = lowerName.endsWith(".pdf") ? "application/pdf" : "application/epub+zip";

        // Intentar primero ReadEra Premium, luego ReadEra estándar, luego selector del sistema
        String[] pkgs = new String[]{"org.readera.premium", "org.readera"};
        for (String pkg : pkgs) {
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(contentUri, mime);
            intent.setPackage(pkg);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                startActivity(intent);
                return;
            } catch (Exception ignored) {}
        }

        Intent generic = new Intent(Intent.ACTION_VIEW);
        generic.setDataAndType(contentUri, mime);
        generic.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(Intent.createChooser(generic, "Abrir libro con"));
        } catch (Exception e) {
            Toast.makeText(this, "No se encontró ninguna app para abrir " + bestMatch.getName(), Toast.LENGTH_LONG).show();
        }
    }

    private static String normalizeText(String s) {
        if (s == null) return "";
        String cleaned = s.split("[:_(]")[0];
        String nfd = Normalizer.normalize(cleaned, Normalizer.Form.NFD);
        String ascii = nfd.replaceAll("\\p{InCombiningDiacriticalMarks}+", "");
        return ascii.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]+", " ").trim();
    }

    private static Set<String> tokens(String s) {
        Set<String> out = new HashSet<>();
        for (String part : normalizeText(s).split("\\s+")) {
            if (part.length() >= 3) out.add(part);
        }
        return out;
    }

    private File findBestBookFile(List<File> roots, String title, String author) {
        List<File> candidates = new ArrayList<>();
        for (File r : roots) {
            collectBookFiles(r, candidates, 0);
        }

        String normTitle = normalizeText(title);
        Set<String> titleTokens = tokens(title);
        Set<String> authorTokens = tokens(author);

        File best = null;
        double bestScore = 0.0;

        for (File f : candidates) {
            String nameNoExt = f.getName().replaceFirst("\\.[^.]+$", "");
            String normFile = normalizeText(nameNoExt);
            double score = 0.0;

            if (!normTitle.isEmpty() && normFile.contains(normTitle)) {
                score += 100.0;
            } else if (!titleTokens.isEmpty()) {
                Set<String> fileTokens = tokens(nameNoExt);
                int overlap = 0;
                for (String t : titleTokens) {
                    if (fileTokens.contains(t)) overlap++;
                }
                double ratio = (double) overlap / titleTokens.size();
                if (ratio >= 0.6) {
                    score += ratio * 80.0;
                }
            }

            if (score > 0 && !authorTokens.isEmpty()) {
                Set<String> fileTokens = tokens(nameNoExt);
                for (String a : authorTokens) {
                    if (fileTokens.contains(a)) {
                        score += 15.0;
                        break;
                    }
                }
            }

            if (f.getName().toLowerCase(Locale.ROOT).endsWith(".epub")) {
                score += 2.0;
            }

            if (score > bestScore) {
                bestScore = score;
                best = f;
            }
        }

        return bestScore >= 50.0 ? best : null;
    }

    private void collectBookFiles(File dir, List<File> out, int depth) {
        if (dir == null || !dir.exists() || !dir.isDirectory() || depth > 4) return;
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File c : children) {
            if (c.isDirectory()) {
                collectBookFiles(c, out, depth + 1);
            } else {
                String n = c.getName().toLowerCase(Locale.ROOT);
                if (n.endsWith(".epub") || n.endsWith(".pdf") || n.endsWith(".mobi") || n.endsWith(".azw3")) {
                    out.add(c);
                }
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQ && filePathCallback != null) {
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null) {
                results = new Uri[]{data.getData()};
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == AUDIO_PERM_REQ && pendingWebPermission != null) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                pendingWebPermission.grant(pendingWebPermission.getResources());
            } else {
                pendingWebPermission.deny();
            }
            pendingWebPermission = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
