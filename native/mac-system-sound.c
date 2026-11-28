// Short, pre-generated notification sounds only.
// System Sound Services delegates playback to macOS; no audio units,
// device enumeration, input, capture, or microphone authorization.
#include <AudioToolbox/AudioServices.h>
#include <CoreFoundation/CoreFoundation.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <stdatomic.h>
#include <stdbool.h>
static uint32_t le32(const unsigned char *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static int fail(const char *stage, OSStatus status) {
    fprintf(stderr, "%s: OSStatus %d\n", stage, (int)status);
    return 1;
}
static atomic_bool finished;
int main(int argc, char **argv) {
    const int validate = argc == 3 && !strcmp(argv[1], "--validate");
    if (argc != 2 && !validate) return fail("arguments", -1);
    const char *name = argv[validate ? 2 : 1];
    FILE *file = fopen(name, "rb");
    if (!file) { perror("open WAV"); return 2; }
    unsigned char header[44];
    if (fread(header, 1, sizeof header, file) != sizeof header ||
        memcmp(header, "RIFF", 4) || memcmp(header + 8, "WAVEfmt ", 8) ||
        le32(header + 16) != 16 || le32(header + 20) != 0x00010001 ||
        le32(header + 24) != 44100 || le32(header + 28) != 88200 ||
        le32(header + 32) != 0x00100002 || memcmp(header + 36, "data", 4)) {
        fclose(file); return fail("WAV header", -2);
    }
    uint32_t bytes = le32(header + 40);
    if (!bytes || bytes > 44100 * 2 * 3 || bytes % 2 ||
        fseek(file, 0, SEEK_END) != 0 || ftell(file) != (long)(44 + bytes)) {
        fclose(file); return fail("WAV size", -3);
    }
    fclose(file);
    if (validate) { puts("WAV validated"); return 0; }
    CFURLRef url = CFURLCreateFromFileSystemRepresentation(kCFAllocatorDefault,
        (const UInt8 *)name, (CFIndex)strlen(name), false);
    if (!url) return fail("create sound URL", -4);
    SystemSoundID sound = 0;
    OSStatus status = AudioServicesCreateSystemSoundID(url, &sound);
    CFRelease(url);
    if (status != noErr) return fail("create system sound", status);
    atomic_init(&finished, false);
    AudioServicesPlaySystemSoundWithCompletion(sound, ^{
        atomic_store_explicit(&finished, true, memory_order_release);
    });
    CFAbsoluteTime deadline = CFAbsoluteTimeGetCurrent() + 6.0;
    while (!atomic_load_explicit(&finished, memory_order_acquire) &&
           CFAbsoluteTimeGetCurrent() < deadline) {
        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.05, false);
    }
    AudioServicesDisposeSystemSoundID(sound);
    if (!atomic_load_explicit(&finished, memory_order_acquire))
        return fail("system sound completion timeout", -5);
    puts("SystemSound playback completed");
    return 0;
}
