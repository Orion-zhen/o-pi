#include <jni.h>
#include <node.h>
#include <string>
#include <unistd.h>

extern "C" JNIEXPORT jboolean JNICALL
Java_dev_opi_android_NodeRuntime_changeDirectory(JNIEnv* env, jobject, jstring directory) {
    const char* path = env->GetStringUTFChars(directory, nullptr);
    if (!path) return JNI_FALSE;
    const bool success = chdir(path) == 0;
    env->ReleaseStringUTFChars(directory, path);
    return success;
}

extern "C" JNIEXPORT jint JNICALL
Java_dev_opi_android_NodeRuntime_start(JNIEnv* env, jobject, jstring script, jint control) {
    const char* path = env->GetStringUTFChars(script, nullptr);
    if (!path) return -1;
    // libuv 会改写进程标题，argv 必须指向同一块连续可写的内存。
    std::string args("node\0", 5);
    args += path;
    env->ReleaseStringUTFChars(script, path);
    args += '\0';
    const auto offset = args.size();
    args += std::to_string(control);
    char* argv[] = {args.data(), args.data() + 5, args.data() + offset, nullptr};
    return node::Start(3, argv);
}
