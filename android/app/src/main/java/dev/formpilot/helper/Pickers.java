package dev.formpilot.helper;

import android.graphics.Rect;
import android.os.Bundle;
import android.view.accessibility.AccessibilityNodeInfo;

import java.util.Calendar;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Date and time fields. Chrome on Android shows them as a button that opens the platform's own
 * picker dialog (android.widget.DatePicker / TimePicker), which has stable view ids. The dialog is
 * operated like a person would: year list, month arrows, day cell; or the time picker's
 * "type in time" mode. "Set" only closes the picker and puts the value into the page's field; it
 * submits nothing.
 */
final class Pickers {
    private Pickers() {}

    private static final Pattern DATE = Pattern.compile("(\\d{4})-(\\d{1,2})-(\\d{1,2})");
    private static final Pattern TIME = Pattern.compile("(\\d{1,2}):(\\d{2})");

    /** `answer` as YYYY-MM-DD. */
    static boolean date(PilotService svc, AccessibilityNodeInfo field, String answer) {
        Matcher m = DATE.matcher(answer);
        if (!m.find()) return false;
        int year = Integer.parseInt(m.group(1));
        int month = Integer.parseInt(m.group(2)) - 1;
        int day = Integer.parseInt(m.group(3));
        if (month < 0 || month > 11 || day < 1 || day > 31) return false;

        if (!open(svc, field, "android:id/datePicker")) return false;
        try {
            // Year: the header opens a scrolling list of years.
            AccessibilityNodeInfo header = byId(svc, "android:id/date_picker_header_year");
            if (header != null && !String.valueOf(header.getText()).trim().equals(String.valueOf(year))) {
                header.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                PilotService.pause(500);
                if (!pickYear(svc, year)) {
                    svc.note("log.txt", "date: year " + year + " not found", true);
                    return false;
                }
                PilotService.pause(500);
            }
            // Month: find which month is shown (in the target year), then step with the arrows.
            int shown = -1;
            for (int k = 0; k < 12 && shown < 0; k++) if (visibleCell(svc, describe(year, k, 1)) != null) shown = k;
            if (shown < 0) {
                svc.note("log.txt", "date: cannot tell which month is shown", true);
                return false;
            }
            String arrow = month > shown ? "android:id/next" : "android:id/prev";
            for (int i = 0; i < Math.abs(month - shown); i++) {
                AccessibilityNodeInfo b = byId(svc, arrow);
                if (b == null || !b.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return false;
                PilotService.pause(350);
            }
            AccessibilityNodeInfo cell = null;
            for (int i = 0; i < 6 && cell == null; i++) {
                cell = visibleCell(svc, describe(year, month, day));
                if (cell == null) PilotService.pause(200);
            }
            if (cell == null) {
                svc.note("log.txt", "date: no cell for " + describe(year, month, day), true);
                return false;
            }
            if (!cell.performAction(AccessibilityNodeInfo.ACTION_CLICK)) svc.tap(cell);
            PilotService.pause(300);
            return confirm(svc);
        } finally {
            closeIfOpen(svc, "android:id/datePicker");
        }
    }

    /** `answer` as HH:MM, 24-hour. */
    static boolean time(PilotService svc, AccessibilityNodeInfo field, String answer) {
        Matcher m = TIME.matcher(answer);
        if (!m.find()) return false;
        int hour = Integer.parseInt(m.group(1));
        int minute = Integer.parseInt(m.group(2));
        if (hour > 23 || minute > 59) return false;

        if (!open(svc, field, "android:id/timePicker")) return false;
        try {
            // AM/PM first, in clock mode, where it is a pair of plain buttons.
            boolean twelve = byId(svc, "android:id/am_label") != null || byId(svc, "android:id/am_pm_spinner") != null;
            AccessibilityNodeInfo half = byId(svc, hour >= 12 ? "android:id/pm_label" : "android:id/am_label");
            if (half != null) {
                half.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                PilotService.pause(250);
            }
            if (byId(svc, "android:id/input_hour") == null) {
                AccessibilityNodeInfo toggle = byId(svc, "android:id/toggle_mode");
                if (toggle == null || !toggle.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return false;
                PilotService.pause(500);
            }
            if (twelve && half == null) chooseHalf(svc, hour >= 12);
            int shownHour = twelve ? (hour % 12 == 0 ? 12 : hour % 12) : hour;
            if (!setField(svc, "android:id/input_hour", String.valueOf(shownHour))) return false;
            if (!setField(svc, "android:id/input_minute", String.format(java.util.Locale.ROOT, "%02d", minute))) return false;
            return confirm(svc);
        } finally {
            closeIfOpen(svc, "android:id/timePicker");
        }
    }

    // ---- helpers ------------------------------------------------------------------------------------

    /** The picker's day-cell description, made the way the picker makes it ("09 November 1989"). */
    private static String describe(int year, int month, int day) {
        Calendar c = Calendar.getInstance();
        c.clear();
        c.set(year, month, day);
        return android.text.format.DateFormat.format("dd MMMM yyyy", c).toString();
    }

    private static boolean open(PilotService svc, AccessibilityNodeInfo field, String pickerId) {
        field.refresh();
        field.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.getId());
        PilotService.pause(250);
        field.performAction(AccessibilityNodeInfo.ACTION_CLICK);
        if (waitFor(svc, pickerId, 2000)) return true;
        // Some pages swallow the accessibility click; a real tap opens the picker.
        svc.tap(field);
        boolean ok = waitFor(svc, pickerId, 2000);
        if (!ok) svc.note("log.txt", "picker " + pickerId + " did not open", true);
        return ok;
    }

    private static boolean waitFor(PilotService svc, String id, long ms) {
        for (long t = 0; t < ms; t += 150) {
            if (byId(svc, id) != null) return true;
            PilotService.pause(150);
        }
        return false;
    }

    private static AccessibilityNodeInfo byId(PilotService svc, String id) {
        AccessibilityNodeInfo root = svc.getRootInActiveWindow();
        if (root == null) return null;
        List<AccessibilityNodeInfo> hits = root.findAccessibilityNodeInfosByViewId(id);
        return hits == null || hits.isEmpty() ? null : hits.get(0);
    }

    /** Scrolls the year list until `year` shows, and picks it. */
    private static boolean pickYear(PilotService svc, int year) {
        String want = String.valueOf(year);
        for (int i = 0; i < 60; i++) {
            AccessibilityNodeInfo list = byId(svc, "android:id/date_picker_year_picker");
            if (list == null) return false;
            int lo = Integer.MAX_VALUE;
            int hi = Integer.MIN_VALUE;
            for (int c = 0; c < list.getChildCount(); c++) {
                AccessibilityNodeInfo item = list.getChild(c);
                if (item == null) continue;
                String t = String.valueOf(item.getText()).trim();
                if (t.equals(want)) {
                    if (!item.performAction(AccessibilityNodeInfo.ACTION_CLICK)) svc.tap(item);
                    return true;
                }
                try {
                    int y = Integer.parseInt(t);
                    lo = Math.min(lo, y);
                    hi = Math.max(hi, y);
                } catch (NumberFormatException ignored) {
                    // not a year
                }
            }
            if (lo == Integer.MAX_VALUE) return false;
            int action = year < lo ? AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD : AccessibilityNodeInfo.ACTION_SCROLL_FORWARD;
            if (!list.performAction(action)) return false;
            PilotService.pause(250);
        }
        return false;
    }

    /** A day cell with this description that is actually on screen (the pager keeps the neighbours too). */
    private static AccessibilityNodeInfo visibleCell(PilotService svc, String description) {
        AccessibilityNodeInfo root = svc.getRootInActiveWindow();
        if (root == null) return null;
        int width = svc.getResources().getDisplayMetrics().widthPixels;
        for (AccessibilityNodeInfo view : root.findAccessibilityNodeInfosByViewId("android:id/month_view")) {
            Rect r = new Rect();
            view.getBoundsInScreen(r);
            if (r.isEmpty() || r.left < 0 || r.right > width) continue;
            for (int c = 0; c < view.getChildCount(); c++) {
                AccessibilityNodeInfo cell = view.getChild(c);
                if (cell != null && description.contentEquals(String.valueOf(cell.getContentDescription()))) return cell;
            }
        }
        return null;
    }

    private static boolean setField(PilotService svc, String id, String value) {
        AccessibilityNodeInfo f = byId(svc, id);
        if (f == null) return false;
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value);
        f.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
        boolean ok = f.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
        PilotService.pause(200);
        f.refresh();
        return ok && value.contentEquals(String.valueOf(f.getText()));
    }

    /** The AM/PM dropdown of the time picker's typing mode. */
    private static void chooseHalf(PilotService svc, boolean pm) {
        AccessibilityNodeInfo spinner = byId(svc, "android:id/am_pm_spinner");
        if (spinner == null) return;
        spinner.performAction(AccessibilityNodeInfo.ACTION_CLICK);
        PilotService.pause(400);
        String want = new java.text.DateFormatSymbols().getAmPmStrings()[pm ? 1 : 0];
        Rect own = new Rect();
        spinner.getBoundsInScreen(own);
        for (android.view.accessibility.AccessibilityWindowInfo w : svc.getWindows()) {
            AccessibilityNodeInfo root = w.getRoot();
            if (root == null) continue;
            for (AccessibilityNodeInfo item : root.findAccessibilityNodeInfosByText(want)) {
                Rect r = new Rect();
                item.getBoundsInScreen(r);
                if (own.contains(r) || !want.contentEquals(String.valueOf(item.getText()).trim())) continue; // the spinner's own label
                if (!item.performAction(AccessibilityNodeInfo.ACTION_CLICK)) svc.tap(item);
                PilotService.pause(300);
                return;
            }
        }
    }

    /** Presses the dialog's "Set" button and waits for the dialog to go away. */
    private static boolean confirm(PilotService svc) {
        AccessibilityNodeInfo set = byId(svc, "android:id/button1");
        if (set == null || !set.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return false;
        for (int i = 0; i < 10; i++) {
            PilotService.pause(150);
            if (byId(svc, "android:id/button1") == null) return true;
        }
        return false;
    }

    /** Never leave a picker open: Cancel it (the page's value stays as it was). */
    private static void closeIfOpen(PilotService svc, String pickerId) {
        if (byId(svc, pickerId) == null) return;
        AccessibilityNodeInfo cancel = byId(svc, "android:id/button2");
        if (cancel != null) cancel.performAction(AccessibilityNodeInfo.ACTION_CLICK);
        else svc.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK);
        PilotService.pause(300);
    }
}
