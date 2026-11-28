// Droply notification playback. Uses only the macOS Audio Queue OUTPUT API.
// No input stream, recording, device enumeration, microphone or permission API.
#include <AudioToolbox/AudioToolbox.h>
#include <CoreFoundation/CoreFoundation.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint32_t le32(const unsigned char *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static void consumed(void *context, AudioQueueRef queue, AudioQueueBufferRef buffer) {
    (void)buffer;
    int *done = context;
    *done = 1;
    AudioQueueStop(queue, false);
}
int main(void) {
    // Only synthesized PCM from the parent process, not a microphone or file.
    FILE *file = stdin;
    unsigned char header[44];
    if (fread(header, 1, sizeof header, file) != sizeof header ||
        memcmp(header, "RIFF", 4) || memcmp(header + 8, "WAVEfmt ", 8) ||
        le32(header + 16) != 16 || le32(header + 20) != 0x00010001 ||
        le32(header + 24) != 44100 || le32(header + 28) != 88200 ||
        le32(header + 32) != 0x00100002 || memcmp(header + 36, "data", 4)) {
        fclose(file); return 2;
    }
    uint32_t bytes = le32(header + 40);
    if (!bytes || bytes > 44100 * 2 * 3 || bytes % 2) { fclose(file); return 2; }
    unsigned char *pcm = malloc(bytes);
    if (!pcm) { fclose(file); return 2; }
    if (fread(pcm, 1, bytes, file) != bytes) { free(pcm); fclose(file); return 2; }
    // No filesystem access or device input is needed.
    AudioStreamBasicDescription format = {
        .mSampleRate = 44100, .mFormatID = kAudioFormatLinearPCM,
        .mFormatFlags = kLinearPCMFormatFlagIsSignedInteger | kLinearPCMFormatFlagIsPacked,
        .mBytesPerPacket = 2, .mFramesPerPacket = 1, .mBytesPerFrame = 2,
        .mChannelsPerFrame = 1, .mBitsPerChannel = 16
    };
    AudioQueueRef queue = NULL;
    AudioQueueBufferRef buffer = NULL;
    int done = 0, ok = 0;
    OSStatus status = AudioQueueNewOutput(&format, consumed, &done,
        CFRunLoopGetCurrent(), kCFRunLoopDefaultMode, 0, &queue);
    if (status != noErr) goto cleanup;
    status = AudioQueueAllocateBuffer(queue, bytes, &buffer);
    if (status != noErr) goto cleanup;
    memcpy(buffer->mAudioData, pcm, bytes);
    buffer->mAudioDataByteSize = bytes;
    status = AudioQueueSetParameter(queue, kAudioQueueParam_Volume, 1.0f);
    if (status != noErr) goto cleanup;
    status = AudioQueueEnqueueBuffer(queue, buffer, 0, NULL);
    if (status != noErr) goto cleanup;
    status = AudioQueueStart(queue, NULL);
    if (status != noErr) goto cleanup;
    // Wait for output buffer consumption and asynchronous playback drain.
    CFAbsoluteTime deadline = CFAbsoluteTimeGetCurrent() + 6.0;
    while (CFAbsoluteTimeGetCurrent() < deadline) {
        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.05, false);
        UInt32 running = 1, size = sizeof running;
        status = AudioQueueGetProperty(queue, kAudioQueueProperty_IsRunning, &running, &size);
        if (status != noErr) goto cleanup;
        if (done && !running) { ok = 1; break; }
    }
cleanup:
    if (queue) AudioQueueDispose(queue, true);
    free(pcm);
    if (!ok) fprintf(stderr, "Audio output failed (status %d)\n", (int)status);
    return ok ? 0 : 1;
}
