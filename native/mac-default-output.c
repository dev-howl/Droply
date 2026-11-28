// Only the Default Output audio unit. Never selects or enumerates hardware,
// opens a capture stream, or invokes any microphone authorization API.
#include <AudioToolbox/AudioToolbox.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdatomic.h>
#include <time.h>

static uint32_t le32(const unsigned char *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
typedef struct {
    int16_t *pcm;
    uint32_t frames;
    atomic_uint position;
} Playback;
static OSStatus supply_pcm(void *ctx, AudioUnitRenderActionFlags *flags,
    const AudioTimeStamp *time, UInt32 bus, UInt32 frames, AudioBufferList *data) {
    (void)flags; (void)time; (void)bus;
    Playback *p = ctx;
    unsigned pos = atomic_load_explicit(&p->position, memory_order_relaxed);
    for (UInt32 b = 0; b < data->mNumberBuffers; b++) {
        AudioBuffer *buf = &data->mBuffers[b];
        if (!buf->mData) continue;
        memset(buf->mData, 0, buf->mDataByteSize);
        int16_t *out = buf->mData;
        UInt32 channels = buf->mNumberChannels;
        if (!channels) continue;
        UInt32 limit = buf->mDataByteSize / (sizeof(int16_t) * channels);
        if (limit > frames) limit = frames;
        for (UInt32 i = 0; i < limit && pos + i < p->frames; i++)
            for (UInt32 c = 0; c < channels; c++) out[i * channels + c] = p->pcm[pos + i];
    }
    atomic_store_explicit(&p->position, pos < p->frames && frames < p->frames - pos ? pos + frames : p->frames, memory_order_release);
    return noErr;
}
static void delay_ms(long ms) {
    struct timespec ts = { ms / 1000, (ms % 1000) * 1000000 };
    nanosleep(&ts, NULL);
}
static int fail(const char *stage, OSStatus status) {
    fprintf(stderr, "%s: OSStatus %d\n", stage, (int)status);
    return 1;
}
int main(int argc, char **argv) {
    int validate = argc == 3 && !strcmp(argv[1], "--validate");
    if (argc != 2 && !validate) return fail("arguments", -1);
    FILE *file = fopen(argv[validate ? 2 : 1], "rb");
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
    if (!bytes || bytes > 44100 * 2 * 3 || bytes % 2) {
        fclose(file); return fail("WAV size", -3);
    }
    Playback p = { .pcm = malloc(bytes), .frames = bytes / 2 };
    atomic_init(&p.position, 0);
    if (!p.pcm) { fclose(file); return fail("PCM allocation", -4); }
    if (fread(p.pcm, 1, bytes, file) != bytes) { free(p.pcm); fclose(file); return fail("PCM read", -5); }
    fclose(file);
    if (validate) { free(p.pcm); puts("WAV validated"); return 0; }
    AudioComponentDescription desc = {
        .componentType = kAudioUnitType_Output,
        .componentSubType = kAudioUnitSubType_DefaultOutput,
        .componentManufacturer = kAudioUnitManufacturer_Apple
    };
    AudioComponent comp = AudioComponentFindNext(NULL, &desc);
    if (!comp) { free(p.pcm); return fail("find DefaultOutput", -6); }
    AudioUnit unit = NULL;
    const char *stage = "create DefaultOutput";
    OSStatus status = AudioComponentInstanceNew(comp, &unit);
    int initialized = 0, started = 0, result = 1;
    if (status != noErr) goto done;
    // Input scope of OUTPUT bus zero means the generated playback samples
    // fed into the speaker unit; it does not refer to the hardware microphone.
    AudioStreamBasicDescription fmt = {
        .mSampleRate = 44100, .mFormatID = kAudioFormatLinearPCM,
        .mFormatFlags = kLinearPCMFormatFlagIsSignedInteger | kLinearPCMFormatFlagIsPacked,
        .mBytesPerPacket = 4, .mFramesPerPacket = 1, .mBytesPerFrame = 4,
        .mChannelsPerFrame = 2, .mBitsPerChannel = 16
    };
    stage = "configure playback format";
    status = AudioUnitSetProperty(unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Input, 0, &fmt, sizeof fmt);
    if (status != noErr) goto done;
    AURenderCallbackStruct cb = { .inputProc = supply_pcm, .inputProcRefCon = &p };
    stage = "configure playback callback";
    status = AudioUnitSetProperty(unit, kAudioUnitProperty_SetRenderCallback, kAudioUnitScope_Input, 0, &cb, sizeof cb);
    if (status != noErr) goto done;
    stage = "initialize DefaultOutput";
    status = AudioUnitInitialize(unit);
    if (status != noErr) goto done;
    initialized = 1;
    stage = "start DefaultOutput";
    status = AudioOutputUnitStart(unit);
    if (status != noErr) goto done;
    started = 1;
    for (int i = 0; i < 250; i++) {
        if (atomic_load_explicit(&p.position, memory_order_acquire) >= p.frames) {
            delay_ms(250); // allow queued audio to drain
            result = 0;
            break;
        }
        delay_ms(20);
    }
    if (result) { stage = "output callback timeout"; status = -7; }
done:
    if (started) AudioOutputUnitStop(unit);
    if (initialized) AudioUnitUninitialize(unit);
    if (unit) AudioComponentInstanceDispose(unit);
    free(p.pcm);
    if (result) return fail(stage, status);
    puts("DefaultOutput playback completed");
    return 0;
}
