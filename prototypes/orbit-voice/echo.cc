// Input is a sequence of 10 ms playback and microphone pairs, 16 kHz mono s16.
#include <modules/audio_processing/include/audio_processing.h>
#include <cstdio>
int main() {
  rtc::scoped_refptr<webrtc::AudioProcessing> apm(webrtc::AudioProcessingBuilder().Create());
  webrtc::AudioProcessing::Config config;
  config.echo_canceller.enabled=true;
  apm->ApplyConfig(config);
  webrtc::StreamConfig fmt(16000,1);
  int16_t ref[160], mic[160], out[160];
  while (std::fread(ref,sizeof(ref),1,stdin)==1) {
    if (!std::fread(mic,sizeof(mic),1,stdin)) return 2;
    if (apm->ProcessReverseStream(ref,fmt,fmt,ref) ||
        apm->set_stream_delay_ms(60) ||
        apm->ProcessStream(mic,fmt,fmt,out)) return 3;
    if (!std::fwrite(out,sizeof(out),1,stdout)) return 4;
  }
  return std::ferror(stdin);
}
