package com.homehub.wall;

import android.app.Activity;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.pdf.PdfDocument;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintDocumentInfo;
import android.print.PrintManager;
import android.print.pdf.PrintedPdfDocument;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import java.io.ByteArrayOutputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Prints a coloring page from the wall screen (Kids → Coloring) with Android's
 * own printing, so any printer the tablet's print service knows works.
 *
 * The page calls window.HomeHubWallPrint.printColoringPage(id). Only an id is
 * accepted, never an address or picture data: the app checks its shape, that
 * the WebView is showing HomeHub, then fetches that page from HomeHub itself
 * (with the screen's own pairing cookie, so only this household's pages
 * exist for it), checks it's a PNG under 4 MB, and opens Android's print
 * dialog with it fitted to one portrait page. One print at a time, at most 10
 * in 10 minutes.
 */
final class ColoringPrinter {
    static final String JS_NAME = "HomeHubWallPrint";

    private final Activity activity;
    private final WebView web;
    private final String host;
    private final ColoringPrint.Limiter limiter = new ColoringPrint.Limiter(ColoringPrint.MAX_PRINTS, ColoringPrint.WINDOW_MS);
    /** When the print in progress started; 0 when none is. */
    private final AtomicLong busySince = new AtomicLong(0);

    ColoringPrinter(Activity activity, WebView web, String host) {
        this.activity = activity;
        this.web = web;
        this.host = host;
    }

    /** Called from the page (on a WebView thread). True when printing is starting. */
    @JavascriptInterface
    public boolean printColoringPage(String id) {
        if (!ColoringPrint.validId(id)) return false;
        long now = System.currentTimeMillis();
        long since = busySince.get();
        if (since != 0 && now - since < ColoringPrint.STUCK_MS) return false;
        if (!busySince.compareAndSet(since, now)) return false;
        synchronized (limiter) {
            if (!limiter.take(now)) {
                busySince.set(0);
                return false;
            }
        }
        activity.runOnUiThread(() -> {
            // getUrl() must be read on the UI thread.
            if (!ColoringPrint.isHomeHubUrl(web.getUrl(), host)) {
                busySince.set(0);
                return;
            }
            String cookie = CookieManager.getInstance().getCookie("https://" + host);
            Thread fetch = new Thread(() -> fetchAndPrint(id, cookie), "coloring-print");
            fetch.setDaemon(true);
            fetch.start();
        });
        return true;
    }

    private void fetchAndPrint(String id, String cookie) {
        Bitmap bitmap = null;
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(ColoringPrint.pageUrl(host, id)).openConnection();
            connection.setConnectTimeout(10_000);
            connection.setReadTimeout(15_000);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setRequestProperty("Accept", "image/png");
            if (cookie != null) connection.setRequestProperty("Cookie", cookie);
            String type = connection.getContentType();
            if (connection.getResponseCode() == 200 && type != null && type.startsWith("image/png")) {
                byte[] bytes = readCapped(connection.getInputStream());
                if (bytes != null && ColoringPrint.isPng(bytes, bytes.length)) {
                    // Size first: a page is 1024×1536; anything far bigger isn't decoded at all.
                    BitmapFactory.Options bounds = new BitmapFactory.Options();
                    bounds.inJustDecodeBounds = true;
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
                    if (ColoringPrint.sizeOk(bounds.outWidth, bounds.outHeight)) {
                        bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                    }
                }
            }
        } catch (Exception | OutOfMemoryError ignored) {
            // Offline, gone or too big: nothing prints (never a crash of the wall screen).
        } finally {
            if (connection != null) connection.disconnect();
        }
        if (bitmap == null) {
            busySince.set(0);
            return;
        }
        Bitmap page = bitmap;
        activity.runOnUiThread(() -> startPrint(page));
    }

    private static byte[] readCapped(InputStream in) throws IOException {
        try (InputStream stream = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[16 * 1024];
            int total = 0;
            for (int read; (read = stream.read(buffer)) != -1; ) {
                total += read;
                if (total > ColoringPrint.MAX_BYTES) return null;
                out.write(buffer, 0, read);
            }
            return out.toByteArray();
        }
    }

    private void startPrint(Bitmap bitmap) {
        if (activity.isFinishing() || activity.isDestroyed()) {
            busySince.set(0);
            return;
        }
        try {
            PrintManager printManager = (PrintManager) activity.getSystemService(Context.PRINT_SERVICE);
            PrintAttributes attributes = new PrintAttributes.Builder()
                    .setMediaSize(PrintAttributes.MediaSize.UNKNOWN_PORTRAIT)
                    .build();
            printManager.print("HomeHub coloring page", new PageAdapter(bitmap), attributes);
        } catch (RuntimeException e) {
            busySince.set(0);
        }
    }

    /** One page: the picture fitted inside the printable area with a small white border. */
    private final class PageAdapter extends PrintDocumentAdapter {
        private final Bitmap bitmap;
        private PrintAttributes attributes;

        PageAdapter(Bitmap bitmap) {
            this.bitmap = bitmap;
        }

        @Override
        public void onLayout(PrintAttributes oldAttributes, PrintAttributes newAttributes, CancellationSignal cancel,
                             LayoutResultCallback callback, Bundle extras) {
            attributes = newAttributes;
            if (cancel.isCanceled()) {
                callback.onLayoutCancelled();
                return;
            }
            PrintDocumentInfo info = new PrintDocumentInfo.Builder("coloring-page.pdf")
                    .setContentType(PrintDocumentInfo.CONTENT_TYPE_PHOTO)
                    .setPageCount(1)
                    .build();
            callback.onLayoutFinished(info, !newAttributes.equals(oldAttributes));
        }

        @Override
        public void onWrite(PageRange[] pages, ParcelFileDescriptor destination, CancellationSignal cancel,
                            WriteResultCallback callback) {
            PrintedPdfDocument pdf = new PrintedPdfDocument(activity, attributes);
            try {
                PdfDocument.Page page = pdf.startPage(0);
                Canvas canvas = page.getCanvas();
                Rect content = page.getInfo().getContentRect();
                // A quarter inch (18 pt) inside what the printer can reach.
                float margin = 18f;
                float[] box = ColoringPrint.fit(bitmap.getWidth(), bitmap.getHeight(),
                        content.left + margin, content.top + margin,
                        content.width() - 2 * margin, content.height() - 2 * margin);
                canvas.drawColor(Color.WHITE);
                Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG);
                canvas.drawBitmap(bitmap, null, new RectF(box[0], box[1], box[2], box[3]), paint);
                pdf.finishPage(page);
                if (cancel.isCanceled()) {
                    callback.onWriteCancelled();
                    return;
                }
                try (FileOutputStream out = new FileOutputStream(destination.getFileDescriptor())) {
                    pdf.writeTo(out);
                }
                callback.onWriteFinished(new PageRange[] {PageRange.ALL_PAGES});
            } catch (IOException | RuntimeException e) {
                callback.onWriteFailed("Couldn't prepare the page");
            } finally {
                pdf.close();
            }
        }

        @Override
        public void onFinish() {
            // Printed, or the dialog was closed: the next print may start.
            busySince.set(0);
        }
    }
}
