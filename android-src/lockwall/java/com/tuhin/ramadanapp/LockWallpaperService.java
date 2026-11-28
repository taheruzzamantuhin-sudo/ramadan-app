package com.tuhin.ramadanapp;

import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Shader;
import android.os.Handler;
import android.os.Looper;
import android.service.wallpaper.WallpaperService;
import android.view.SurfaceHolder;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;

/**
 * Live wallpaper: the user's own photo (or a deep-green premium
 * background) with a pro card in the middle showing one of Allah's 99
 * names at a time — Bangla name only, with a small red heart — changing
 * serially every 15 seconds (1 → 99 → 1 …). Fully offline: the names
 * are compiled in (LockNames), the photo and the on/off setting are
 * read from the app-private files the web side writes through the
 * Filesystem plugin (files/lockwall/).
 *
 * Battery care: the 15-second ticker runs only while the wallpaper is
 * actually visible (lock screen / home screen showing); when hidden it
 * stops completely and nothing is drawn.
 */
public class LockWallpaperService extends WallpaperService {

    @Override
    public Engine onCreateEngine() {
        return new LockEngine();
    }

    private class LockEngine extends Engine {
        private static final long INTERVAL_MS = 15000;
        private final Handler handler = new Handler(Looper.getMainLooper());
        private boolean visible = false;
        private int width = 0;
        private int height = 0;
        private int index = 0;
        private Bitmap photo = null;
        private long photoStamp = -1;

        private final Runnable tick = new Runnable() {
            @Override
            public void run() {
                index = (index + 1) % LockNames.BANGLA.length;
                saveIndex();
                draw();
                if (visible) {
                    handler.postDelayed(this, INTERVAL_MS);
                }
            }
        };

        @Override
        public void onCreate(SurfaceHolder surfaceHolder) {
            super.onCreate(surfaceHolder);
            SharedPreferences prefs = getSharedPreferences("lockwall_prefs", MODE_PRIVATE);
            index = prefs.getInt("name_index", 0);
            if (index < 0 || index >= LockNames.BANGLA.length) index = 0;
        }

        @Override
        public void onVisibilityChanged(boolean nowVisible) {
            visible = nowVisible;
            handler.removeCallbacks(tick);
            if (nowVisible) {
                draw();
                handler.postDelayed(tick, INTERVAL_MS);
            }
        }

        @Override
        public void onSurfaceChanged(SurfaceHolder holder, int format, int w, int h) {
            super.onSurfaceChanged(holder, format, w, h);
            width = w;
            height = h;
            draw();
        }

        @Override
        public void onSurfaceDestroyed(SurfaceHolder holder) {
            visible = false;
            handler.removeCallbacks(tick);
            super.onSurfaceDestroyed(holder);
        }

        @Override
        public void onDestroy() {
            handler.removeCallbacks(tick);
            super.onDestroy();
        }

        private void saveIndex() {
            try {
                getSharedPreferences("lockwall_prefs", MODE_PRIVATE)
                        .edit().putInt("name_index", index).apply();
            } catch (Exception ignored) {
                // persistence is a nicety; the sequence just restarts
            }
        }

        /** files/lockwall/settings.json — {"enabled": false} hides the card. */
        private boolean namesEnabled() {
            try {
                File f = new File(getFilesDir(), "lockwall/settings.json");
                if (!f.exists()) return true;
                FileInputStream in = new FileInputStream(f);
                byte[] buf = new byte[(int) Math.min(f.length(), 4096)];
                int read = in.read(buf);
                in.close();
                if (read <= 0) return true;
                JSONObject o = new JSONObject(new String(buf, 0, read, "UTF-8"));
                return o.optBoolean("enabled", true);
            } catch (Exception e) {
                return true;
            }
        }

        /** The user's chosen photo, decoded downsampled; null → default green. */
        private Bitmap currentPhoto(int targetW, int targetH) {
            try {
                File f = new File(getFilesDir(), "lockwall/photo.jpg");
                if (!f.exists()) {
                    photo = null;
                    photoStamp = -1;
                    return null;
                }
                long stamp = f.lastModified() * 1000003L + f.length();
                if (photo != null && stamp == photoStamp) return photo;
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                BitmapFactory.decodeFile(f.getAbsolutePath(), bounds);
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;
                int sample = 1;
                int maxDim = Math.max(targetW, targetH);
                while (bounds.outWidth / sample > maxDim * 2 || bounds.outHeight / sample > maxDim * 2) {
                    sample *= 2;
                }
                BitmapFactory.Options opts = new BitmapFactory.Options();
                opts.inSampleSize = sample;
                Bitmap decoded = BitmapFactory.decodeFile(f.getAbsolutePath(), opts);
                if (decoded != null) {
                    photo = decoded;
                    photoStamp = stamp;
                }
                return photo;
            } catch (Exception e) {
                return photo;
            }
        }

        private void draw() {
            SurfaceHolder holder = getSurfaceHolder();
            Canvas canvas = null;
            try {
                canvas = holder.lockCanvas();
                if (canvas == null) return;
                int w = width > 0 ? width : canvas.getWidth();
                int h = height > 0 ? height : canvas.getHeight();
                drawFrame(canvas, w, h);
            } catch (Exception ignored) {
                // surface went away mid-draw — next tick redraws
            } finally {
                if (canvas != null) {
                    try {
                        holder.unlockCanvasAndPost(canvas);
                    } catch (Exception ignored) {
                    }
                }
            }
        }

        private void drawFrame(Canvas canvas, int w, int h) {
            // ---- background: user photo (cover-crop) or deep green ----
            Bitmap bg = currentPhoto(w, h);
            if (bg != null) {
                float scale = Math.max((float) w / bg.getWidth(), (float) h / bg.getHeight());
                float dw = bg.getWidth() * scale;
                float dh = bg.getHeight() * scale;
                canvas.drawBitmap(bg, (w - dw) / 2f, (h - dh) / 2f, null);
                // a whisper of darkening so the card always sits calmly
                Paint shade = new Paint();
                shade.setColor(Color.argb(38, 0, 0, 0));
                canvas.drawRect(0, 0, w, h, shade);
            } else {
                Paint grad = new Paint();
                grad.setShader(new LinearGradient(0, 0, 0, h,
                        new int[]{0xFF07382A, 0xFF0B3D2E, 0xFF051F18},
                        new float[]{0f, 0.55f, 1f}, Shader.TileMode.CLAMP));
                canvas.drawRect(0, 0, w, h, grad);
            }

            if (!namesEnabled()) return;

            // ---- the card (pro look, after the approved mockup) ----
            int gold = 0xFFD4AF37;
            float cardW = w * 0.92f;
            float pad = cardW * 0.05f;
            float badgeR = cardW * 0.078f;
            float titleSize = cardW * 0.040f;
            float nameSize = cardW * 0.089f;

            Paint namePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
            namePaint.setColor(Color.WHITE);
            namePaint.setTextSize(nameSize);
            namePaint.setFakeBoldText(true);
            String name = LockNames.BANGLA[index];
            float nameW = namePaint.measureText(name);
            float heartW = nameSize * 0.62f;

            float textBlockH = titleSize * 1.35f + nameSize * 1.30f;
            float cardH = Math.max(badgeR * 2f, textBlockH) + pad * 1.7f;
            float cardX = (w - cardW) / 2f;
            float cardY = h * 0.40f - cardH / 2f;
            RectF card = new RectF(cardX, cardY, cardX + cardW, cardY + cardH);
            float radius = cardH * 0.30f;

            Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
            fill.setShader(new LinearGradient(cardX, cardY, cardX, cardY + cardH,
                    new int[]{0xFF0C4030, 0xFF06231B},
                    new float[]{0f, 1f}, Shader.TileMode.CLAMP));
            canvas.drawRoundRect(card, radius, radius, fill);
            Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
            stroke.setStyle(Paint.Style.STROKE);
            stroke.setStrokeWidth(Math.max(2.5f, cardW * 0.0045f));
            stroke.setColor(gold);
            canvas.drawRoundRect(card, radius, radius, stroke);

            // ---- badge: gold ring with crescent + star ----
            float badgeCx = cardX + pad + badgeR;
            float badgeCy = cardY + cardH / 2f;
            Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG);
            ring.setStyle(Paint.Style.STROKE);
            ring.setStrokeWidth(Math.max(2f, cardW * 0.004f));
            ring.setColor(gold);
            canvas.drawCircle(badgeCx, badgeCy, badgeR, ring);

            Paint goldFill = new Paint(Paint.ANTI_ALIAS_FLAG);
            goldFill.setColor(gold);
            goldFill.setStyle(Paint.Style.FILL);
            float cr = badgeR * 0.58f;
            Path crescent = new Path();
            crescent.setFillType(Path.FillType.EVEN_ODD);
            crescent.addCircle(badgeCx - cr * 0.12f, badgeCy, cr, Path.Direction.CW);
            crescent.addCircle(badgeCx + cr * 0.30f, badgeCy - cr * 0.28f, cr * 0.80f, Path.Direction.CW);
            canvas.drawPath(crescent, goldFill);
            canvas.drawPath(starPath(badgeCx + cr * 0.52f, badgeCy - cr * 0.55f, cr * 0.34f), goldFill);

            // ---- texts ----
            float textX = badgeCx + badgeR + pad * 0.95f;
            Paint titlePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
            titlePaint.setColor(gold);
            titlePaint.setTextSize(titleSize);
            titlePaint.setFakeBoldText(true);
            float titleBaseline = cardY + (cardH - textBlockH) / 2f + titleSize * 1.05f;
            canvas.drawText("আল্লাহর ৯৯ নাম", textX, titleBaseline, titlePaint);

            float nameBaseline = titleBaseline + nameSize * 1.22f;
            canvas.drawText(name, textX, nameBaseline, namePaint);

            // ---- red heart beside the name ----
            float heartCx = textX + nameW + heartW * 0.85f;
            float heartCy = nameBaseline - nameSize * 0.36f;
            Paint heartPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
            heartPaint.setColor(0xFFEF4056);
            heartPaint.setStyle(Paint.Style.FILL);
            canvas.drawPath(heartPath(heartCx, heartCy, heartW * 0.52f), heartPaint);
        }

        private Path starPath(float cx, float cy, float r) {
            Path p = new Path();
            double inner = r * 0.45;
            for (int i = 0; i < 10; i++) {
                double rad = (i % 2 == 0) ? r : inner;
                double ang = -Math.PI / 2 + i * Math.PI / 5;
                float x = (float) (cx + rad * Math.cos(ang));
                float y = (float) (cy + rad * Math.sin(ang));
                if (i == 0) p.moveTo(x, y); else p.lineTo(x, y);
            }
            p.close();
            return p;
        }

        private Path heartPath(float cx, float cy, float s) {
            Path p = new Path();
            p.moveTo(cx, cy + s * 0.95f);
            p.cubicTo(cx - s * 1.5f, cy + s * 0.1f, cx - s * 0.95f, cy - s * 1.05f, cx, cy - s * 0.30f);
            p.cubicTo(cx + s * 0.95f, cy - s * 1.05f, cx + s * 1.5f, cy + s * 0.1f, cx, cy + s * 0.95f);
            p.close();
            return p;
        }
    }
}
