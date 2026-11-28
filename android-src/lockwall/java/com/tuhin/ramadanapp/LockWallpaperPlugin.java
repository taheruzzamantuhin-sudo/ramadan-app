package com.tuhin.ramadanapp;

import android.app.Activity;
import android.app.WallpaperInfo;
import android.app.WallpaperManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Tiny bridge for the lock-screen live wallpaper. The one job that
 * matters most: {@link #openPicker} fires the system's live-wallpaper
 * preview for OUR service directly (ACTION_CHANGE_LIVE_WALLPAPER with
 * our component), so from the app's "লক স্ক্রিনে বসান" button the user
 * lands on the system preview of this exact wallpaper and finishes
 * with a single "Set wallpaper" tap there — no list to hunt through.
 * If a phone's firmware lacks that intent, it falls back to the
 * live-wallpaper chooser, then to the general wallpaper settings.
 */
@CapacitorPlugin(name = "LockWallpaper")
public class LockWallpaperPlugin extends Plugin {

    @PluginMethod
    public void openPicker(PluginCall call) {
        ComponentName component = new ComponentName(getContext(), LockWallpaperService.class);
        Intent direct = new Intent(WallpaperManager.ACTION_CHANGE_LIVE_WALLPAPER);
        direct.putExtra(WallpaperManager.EXTRA_LIVE_WALLPAPER_COMPONENT, component);
        if (tryStart(direct)) {
            call.resolve();
            return;
        }
        Intent chooser = new Intent(WallpaperManager.ACTION_LIVE_WALLPAPER_CHOOSER);
        if (tryStart(chooser)) {
            call.resolve();
            return;
        }
        Intent general = new Intent(Intent.ACTION_SET_WALLPAPER);
        if (tryStart(general)) {
            call.resolve();
            return;
        }
        call.reject("ওয়ালপেপারের সেটিংস খোলা যাচ্ছে না — ফোনের Settings → Wallpaper থেকে চেষ্টা করুন");
    }

    private boolean tryStart(Intent intent) {
        try {
            Activity activity = getActivity();
            if (activity != null) {
                activity.startActivity(intent);
            } else {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** Whether our live wallpaper is the currently set wallpaper. */
    @PluginMethod
    public void isActive(PluginCall call) {
        boolean active = false;
        try {
            Context ctx = getContext();
            WallpaperInfo info = WallpaperManager.getInstance(ctx).getWallpaperInfo();
            if (info != null
                    && ctx.getPackageName().equals(info.getPackageName())
                    && LockWallpaperService.class.getName().equals(info.getServiceName())) {
                active = true;
            }
        } catch (Exception ignored) {
            // leave active = false
        }
        JSObject ret = new JSObject();
        ret.put("active", active);
        call.resolve(ret);
    }
}
