package com.homehub.wall;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

import java.util.Iterator;

public class PrinterStateTest {
    private static final String SERIAL = FakePrinter.SERIAL;
    private final PrinterState state = new PrinterState();
    private long at = 1_000_000;

    private boolean say(String print) throws Exception {
        return state.take(new JSONObject("{\"print\":" + print + "}"), at);
    }

    private JSONObject report() throws Exception {
        return state.report(SERIAL, at);
    }

    @Test
    public void nothingUntilThePrinterSaysItsState() throws Exception {
        assertEquals(0, report().length());
        assertFalse(say("{\"mc_percent\":40}"));
        assertEquals(0, report().length());
        assertFalse(state.take(new JSONObject("{\"system\":{}}"), at));
    }

    @Test
    public void partialUpdatesAreLaidOverTheLast() throws Exception {
        assertTrue(say("{\"gcode_state\":\"RUNNING\",\"mc_percent\":40,\"mc_remaining_time\":75,\"layer_num\":10,\"total_layer_num\":200,\"subtask_name\":\"dragon\",\"task_id\":\"12345\"}"));
        assertFalse(say("{\"mc_percent\":41}"));
        JSONObject out = report();
        assertEquals("printing", out.getString("state"));
        assertEquals(41, out.getInt("percent"));
        assertEquals(75, out.getInt("minutesLeft"));
        assertEquals(10, out.getInt("layer"));
        assertEquals(200, out.getInt("layers"));
        assertEquals("dragon", out.getString("name"));
        assertTrue(out.getString("job").matches("[0-9a-f]{16}"));
        assertFalse("never the printer's own ids", out.toString().contains("12345") || out.toString().contains(SERIAL));
    }

    @Test
    public void onlyTheFieldsHomeHubNeeds() throws Exception {
        say("{\"gcode_state\":\"RUNNING\",\"mc_percent\":1,\"ipcam\":{\"rtsp_url\":\"x\"},\"net\":{\"ip\":\"1\"},\"wifi_signal\":\"-40dBm\"}");
        for (Iterator<String> keys = report().keys(); keys.hasNext(); ) {
            String key = keys.next();
            assertTrue(key, "state percent minutesLeft layer layers problem name job".contains(key));
        }
    }

    @Test
    public void preparingDoesNotRepeatTheLastPrintsNumbers() throws Exception {
        say("{\"gcode_state\":\"FINISH\",\"mc_percent\":100,\"layer_num\":200}");
        assertEquals("finished", report().getString("state"));
        say("{\"gcode_state\":\"PREPARE\"}");
        assertEquals("preparing", report().getString("state"));
        assertFalse(report().has("percent"));
        assertFalse(report().has("layer"));
    }

    @Test
    public void aCancelledPrintIsNotAFailure() throws Exception {
        say("{\"gcode_state\":\"RUNNING\"}");
        at += 60_000;
        say("{\"gcode_state\":\"FAILED\"}");
        assertEquals("waits before calling it", "printing", report().getString("state"));
        at += 1_000;
        say("{\"print_error\":" + PrinterState.CANCELLED_BY_PERSON + "}");
        assertEquals("cancelled", report().getString("state"));
        say("{\"print_error\":0}");
        at += 60_000;
        assertEquals("cancelled", report().getString("state"));
        say("{\"gcode_state\":\"PREPARE\"}");
        say("{\"gcode_state\":\"RUNNING\"}");
        say("{\"gcode_state\":\"FAILED\"}");
        at += PrinterState.FAILED_WAIT_MS;
        assertEquals("the next one can fail", "failed", report().getString("state"));
    }

    @Test
    public void cancellingAPausedPrintIsNotACallForHelp() throws Exception {
        say("{\"gcode_state\":\"PAUSE\",\"stg_cur\":16}");
        at += 60_000;
        assertEquals("paused", report().getString("state"));
        say("{\"print_error\":" + PrinterState.CANCELLED_BY_PERSON + "}");
        assertEquals("paused", report().getString("state"));
    }

    @Test
    public void pausesThatNeedAPerson() throws Exception {
        Object[][] cases = {
            {"\"stg_cur\":16", "paused", null}, {"\"stg_cur\":5", "paused", null}, {"\"stg_cur\":30", "paused", null}, {"\"stg_cur\":255", "paused", null},
            {"\"stg_cur\":6", "help", "filament"}, {"\"print_error\":134184977", "help", "filament"}, {"\"stg_cur\":17", "help", "cover"},
            {"\"stg_cur\":35", "help", "jam"}, {"\"stg_cur\":20", "help", "heat"}, {"\"stg_cur\":26", "help", "other"}, {"\"print_error\":50331649", "help", "other"},
        };
        for (Object[] one : cases) {
            PrinterState fresh = new PrinterState();
            fresh.take(new JSONObject("{\"print\":{\"gcode_state\":\"RUNNING\"}}"), 0);
            fresh.take(new JSONObject("{\"print\":{\"gcode_state\":\"PAUSE\"," + one[0] + "}}"), 1_000);
            assertEquals("a short pause isn't one: " + one[0], "printing", fresh.state(5_000));
            JSONObject out = fresh.report(SERIAL, 1_000 + PrinterState.PAUSE_WAIT_MS);
            assertEquals((String) one[0], one[1], out.getString("state"));
            assertEquals((String) one[0], one[2], out.has("problem") ? out.getString("problem") : null);
        }
    }

    @Test
    public void oddValuesAreIgnored() throws Exception {
        say("{\"gcode_state\":\"RUNNING\",\"mc_percent\":\"lots\",\"mc_remaining_time\":1.5,\"layer_num\":{},\"task_id\":\"0\",\"subtask_id\":\"0\"}");
        JSONObject out = report();
        assertFalse(out.has("percent"));
        assertFalse(out.has("minutesLeft"));
        assertFalse(out.has("layer"));
        assertFalse("0 isn't a job", out.has("job"));
        say("{\"gcode_state\":\"SOMETHING_NEW\"}");
        assertFalse(report().has("state"));
        assertNull(state.state(at));
    }

    @Test
    public void aSecondPrintIsAnotherJob() throws Exception {
        say("{\"gcode_state\":\"RUNNING\",\"subtask_id\":\"7\"}");
        String first = report().getString("job");
        say("{\"subtask_id\":\"8\"}");
        assertNotEquals(first, report().getString("job"));
    }
}
