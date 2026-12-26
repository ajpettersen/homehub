package com.homehub.wall;

import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Objects;

/**
 * What the 3D printer last said, and the few words of it that go to HomeHub.
 *
 * P1-series printers send only what changed, so each message is laid over the
 * last. Times are the caller's own steady clock, in milliseconds.
 */
final class PrinterState {
    /** Stopping a print at the printer or in Bambu Studio shows this code for a moment, then "FAILED". */
    static final int CANCELLED_BY_PERSON = 50348044;
    /** "FAILED" waits this long for that code before it's called a failure. */
    static final long FAILED_WAIT_MS = 10_000;
    /** A pause shorter than this isn't one (a filament change), and why it paused can come a moment later. */
    static final long PAUSE_WAIT_MS = 15_000;

    private String raw;
    private long rawAt;
    private boolean cancelled;
    private Integer percent;
    private Integer minutesLeft;
    private Integer layer;
    private Integer layers;
    private int error;
    private int stage = -1;
    private String name;
    private String file;
    private String taskId;
    private String subtaskId;
    /** What was reported before the state that's being waited on. */
    private String settled;

    /** Lays one message over the last. True when it carried the printer's state. */
    synchronized boolean take(JSONObject message, long now) {
        JSONObject print = message.optJSONObject("print");
        if (print == null) return false;
        Integer value;
        if ((value = number(print, "mc_percent")) != null) percent = value;
        if ((value = number(print, "mc_remaining_time")) != null) minutesLeft = value;
        if ((value = number(print, "layer_num")) != null) layer = value;
        if ((value = number(print, "total_layer_num")) != null) layers = value;
        if ((value = number(print, "stg_cur")) != null) stage = value;
        if ((value = number(print, "print_error")) != null) {
            error = value;
            if (value == CANCELLED_BY_PERSON) cancelled = true;
        }
        if (print.has("subtask_name")) name = text(print, "subtask_name");
        if (print.has("gcode_file")) file = text(print, "gcode_file");
        if (print.has("task_id")) taskId = text(print, "task_id");
        if (print.has("subtask_id")) subtaskId = text(print, "subtask_id");
        String state = print.has("gcode_state") ? text(print, "gcode_state") : null;
        if (state == null) return false;
        if (!state.equals(raw)) {
            String before = settledState(now);
            if (before != null) settled = before;
            raw = state;
            rawAt = now;
            if ("PREPARE".equals(state) || "SLICING".equals(state) || "RUNNING".equals(state)) cancelled = false;
        }
        return true;
    }

    /** idle, preparing, printing, paused, help, finished, failed or cancelled; null when it can't be told. */
    synchronized String state(long now) {
        String current = settledState(now);
        return current != null || !waiting(now) ? current : settled;
    }

    /** "FAILED" or "PAUSE" too new to call. */
    private boolean waiting(long now) {
        if ("FAILED".equals(raw)) return !cancelled && now - rawAt < FAILED_WAIT_MS;
        return "PAUSE".equals(raw) && now - rawAt < PAUSE_WAIT_MS;
    }

    private String settledState(long now) {
        if (raw == null || waiting(now)) return null;
        switch (raw) {
            case "IDLE": return "idle";
            case "PREPARE":
            case "SLICING": return "preparing";
            case "RUNNING": return "printing";
            case "FINISH": return "finished";
            case "FAILED": return cancelled ? "cancelled" : "failed";
            case "PAUSE": return problem() == null ? "paused" : "help";
            default: return null;
        }
    }

    /** Why a paused print needs a person; null for a pause someone asked for, or an unknown reason. */
    private String problem() {
        // 07xx-8011: the filament ran out (AMS slot or outside spool).
        if ((error >>> 24) == 0x07 && (error & 0xFFFF) == 0x8011) return "filament";
        switch (stage) {
            case 6: return "filament";
            case 17: return "cover";
            case 32:
            case 35: return "jam";
            case 20:
            case 21:
            case 27:
            case 28: return "heat";
            case 23:
            case 26:
            case 33:
            case 34: return "other";
            default: return error != 0 && error != CANCELLED_BY_PERSON ? "other" : null;
        }
    }

    /** A short hash of the printer's own job number, so one print can be told from the next; null when it has none. */
    private String job(String serial) {
        String id = real(subtaskId) ? subtaskId : real(taskId) ? taskId : null;
        if (id == null) return null;
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest((serial + ":" + id).getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (int i = 0; i < 8; i++) hex.append(String.format("%02x", digest[i] & 0xff));
            return hex.toString();
        } catch (NoSuchAlgorithmException impossible) {
            return null;
        }
    }

    private static boolean real(String id) {
        return id != null && !id.isEmpty() && !id.matches("0+");
    }

    /** What HomeHub is told: a fixed set of fields, nothing passed through. HomeHub checks each again. */
    synchronized JSONObject report(String serial, long now) throws JSONException {
        JSONObject out = new JSONObject();
        String state = state(now);
        if (state == null) return out;
        out.put("state", state);
        boolean going = "printing".equals(state) || "paused".equals(state) || "help".equals(state);
        if (going) {
            if (percent != null) out.put("percent", (int) percent);
            if (minutesLeft != null) out.put("minutesLeft", (int) minutesLeft);
            if (layer != null) out.put("layer", (int) layer);
            if (layers != null) out.put("layers", (int) layers);
        }
        if ("help".equals(state)) out.put("problem", Objects.requireNonNullElse(problem(), "other"));
        if (going || "preparing".equals(state) || "failed".equals(state)) {
            String called = name != null && !name.isEmpty() ? name : file == null ? null : file.substring(file.lastIndexOf('/') + 1);
            if (called != null && !called.isEmpty()) out.put("name", called.length() > 200 ? called.substring(0, 200) : called);
        }
        String job = job(serial);
        if (job != null) out.put("job", job);
        return out;
    }

    private static Integer number(JSONObject from, String key) {
        Object value = from.opt(key);
        if (value instanceof Number) {
            double number = ((Number) value).doubleValue();
            return number == Math.rint(number) && Math.abs(number) <= Integer.MAX_VALUE ? (Integer) (int) number : null;
        }
        if (value instanceof String && ((String) value).matches("-?\\d{1,9}")) return Integer.valueOf((String) value);
        return null;
    }

    private static String text(JSONObject from, String key) {
        Object value = from.opt(key);
        if (!(value instanceof String) && !(value instanceof Number)) return null;
        String text = value.toString();
        return text.length() > 500 ? text.substring(0, 500) : text;
    }
}
