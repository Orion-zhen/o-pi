#include <jni.h>
#include <node.h>
#include <string>

extern "C" JNIEXPORT void JNICALL
Java_dev_opi_android_NodeRuntime_start(JNIEnv* env, jobject, jstring script, jint control) {
    const char* path = env->GetStringUTFChars(script, nullptr);
    if (!path) return;
    // libuv 会改写进程标题，argv 必须指向同一块连续可写的内存。
    std::string args("node\0", 5);
    args += path;
    env->ReleaseStringUTFChars(script, path);
    args += '\0';
    const auto offset = args.size();
    args += std::to_string(control);
    char* argv[] = {args.data(), args.data() + 5, args.data() + offset, nullptr};
    node::Start(3, argv);
}
