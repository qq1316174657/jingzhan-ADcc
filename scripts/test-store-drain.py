"""用 JVM 和内存偏好设置验证原生合并写入的加锁、删除和覆盖顺序。"""
from pathlib import Path
import subprocess
import tempfile

src = (Path(__file__).resolve().parents[1] /
       "native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java").read_text()
methods = src[src.index("    private static final class PendingWrite"):
              src.index("    public static boolean storePut(Context")]
test = """
import java.util.*;
import java.util.concurrent.*;

class DrainTest {
    static final Object STORE_LOCK = new Object();
    static final int PREF_STORE = 0;
    static final Context appCtxRef = new Context();
    static final Map<String,String> disk = new HashMap<>();
    static final CountDownLatch started = new CountDownLatch(1), resume = new CountDownLatch(1);
    static class Context {
        static final int MODE_PRIVATE = 0;
        SharedPreferences getSharedPreferences(int x, int y) { return new SharedPreferences(); }
    }
    static class SharedPreferences {
        Editor edit() { return new Editor(); }
        static class Editor {
            Map<String,String> edits = new HashMap<>();
            void putString(String k,String v) { edits.put(k,v); }
            boolean commit() {
                if (!Thread.holdsLock(STORE_LOCK)) throw new AssertionError("unordered commit");
                disk.putAll(edits);
                return true;
            }
        }
    }
    static String encryptPrefValue(Context ctx,String raw) throws Exception {
        if (Thread.holdsLock(STORE_LOCK)) throw new AssertionError("bridge lock held during encryption");
        started.countDown();
        if (!resume.await(3,TimeUnit.SECONDS)) throw new AssertionError("write blocked");
        return "enc-"+raw;
    }
    static String formatThrowableBrief(Exception e) { throw new AssertionError(e); }
    static void appendDiagLogEx(Object... args) { throw new AssertionError("flush failed"); }
""" + methods + """
    public static void main(String[] args) throws Exception {
        for(String key : Arrays.asList("deleted","auth","newer","stable","same"))
            STORE_PENDING.put(key,new PendingWrite("old"));
        FutureTask<Void> job = new FutureTask<>(() -> {flushStorePending();return null;});
        new Thread(job).start();
        if(!started.await(3,TimeUnit.SECONDS)) throw new AssertionError("drain never started");
        synchronized(STORE_LOCK) {
            dropStorePendingLocked("deleted");
            dropStorePendingLocked("auth");
            disk.put("auth","new-login");
            STORE_PENDING.put("newer",new PendingWrite("new"));
            STORE_PENDING.put("same",new PendingWrite("old"));
        }
        resume.countDown();
        job.get(4,TimeUnit.SECONDS);
        if (disk.size()!=2 || !"enc-old".equals(disk.get("stable")) || !"new-login".equals(disk.get("auth"))
            || STORE_PENDING.size()!=2) throw new AssertionError("stale batch incorrectly published");
        flushStorePending();
        if (!"enc-new".equals(disk.get("newer")) || !"enc-old".equals(disk.get("same"))
            || disk.containsKey("deleted") || !STORE_PENDING.isEmpty()) throw new AssertionError("late write");
        System.out.println("PASS pending writes, concurrent login, delete, replacement and equal-value replacement");
    }
}
"""
with tempfile.TemporaryDirectory() as tmp:
    Path(tmp, "DrainTest.java").write_text(test)
    subprocess.run(["javac", "DrainTest.java"], cwd=tmp, check=True)
    subprocess.run(["java", "-cp", tmp, "DrainTest"], cwd=tmp, check=True, timeout=12)
