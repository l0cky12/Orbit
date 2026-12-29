// Times the C library that Skydocked uses. Run it from a model folder with the lines to speak on standard input:
//   speed THREADS kokoro|kokoro-8bit|piper|kitten TRIAL KITTEN_SPEAKER SPEED
#include "c-api.h"
#include <errno.h>
#include <limits.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include <sys/resource.h>
#include <string.h>
double seconds(clockid_t id){
 struct timespec t; clock_gettime(id,&t);return t.tv_sec+t.tv_nsec/1e9;
}

static int integer(const char *text, int min, int max, int *result) {
 char *end;
 errno = 0;
 long value = strtol(text, &end, 10);
 if(errno || end == text || *end || value < min || value > max) return 0;
 *result = (int)value;
 return 1;
}

static int usage(void) {
 fprintf(stderr, "Usage: speed THREADS kokoro|kokoro-8bit|piper|kitten TRIAL KITTEN_SPEAKER SPEED\n"
                 "THREADS and SPEED must be positive, TRIAL >= 0, KITTEN_SPEAKER 0..7.\n");
 return 2;
}

int main(int argc,char **argv){
 if(argc != 6) return usage();
 int threads, trial, speaker;
 if(!integer(argv[1], 1, INT_MAX, &threads) || !integer(argv[3], 0, INT_MAX, &trial) ||
    !integer(argv[4], 0, 7, &speaker)) return usage();
 char *end;
 errno = 0;
 float speed = strtof(argv[5], &end);
 if(errno || *end || !isfinite(speed) || speed <= 0) return usage();

 const char *name = argv[2];
 int kitten = !strcmp(name, "kitten");
 int vits = !strcmp(name, "piper");
 if(!kitten && !vits && strcmp(name, "kokoro") && strcmp(name, "kokoro-8bit")) return usage();
 SherpaOnnxOfflineTtsConfig config={0};
 config.model.provider="cpu";
 config.model.num_threads=threads;
 if(kitten){
  config.model.kitten.model="model.int8.onnx";config.model.kitten.tokens="tokens.txt";config.model.kitten.data_dir="espeak-ng-data";config.model.kitten.voices="voices.bin";
 }else if(vits){
  config.model.vits.model="en_US-kristin-medium.onnx";config.model.vits.tokens="tokens.txt";config.model.vits.data_dir="espeak-ng-data";
 }else{
  config.model.kokoro.model=!strcmp(name,"kokoro") ? "model.onnx" : "model.int8.onnx";
  config.model.kokoro.tokens="tokens.txt";config.model.kokoro.data_dir="espeak-ng-data";config.model.kokoro.voices="voices.bin";config.model.kokoro.lang="en-us";
 }
 double t=seconds(CLOCK_MONOTONIC);
 const SherpaOnnxOfflineTts *tts=SherpaOnnxCreateOfflineTts(&config);
 if(!tts)return 1;
 double load=seconds(CLOCK_MONOTONIC)-t;
 char line[8192];
 for(int i=0;fgets(line,sizeof(line),stdin);i++){
  line[strcspn(line,"\n")]=0;
  SherpaOnnxGenerationConfig g={0};g.sid=kitten?speaker:vits?0:3;g.silence_scale=.2;g.speed=speed;
  t=seconds(CLOCK_MONOTONIC);double cpu=seconds(CLOCK_PROCESS_CPUTIME_ID);
  const SherpaOnnxGeneratedAudio *a=SherpaOnnxOfflineTtsGenerateWithConfig(tts,line,&g,NULL,NULL);
  if(!a||a->n<=0)return 2;
  if(i==0) fprintf(stderr,"%s rate=%d\n",name,a->sample_rate);
  struct rusage r; getrusage(RUSAGE_SELF,&r);
  printf("%s,%d,%d,%d,%.4f,%.4f,%.4f,%.4f,%ld\n",name,threads,trial,i,load,seconds(CLOCK_MONOTONIC)-t,seconds(CLOCK_PROCESS_CPUTIME_ID)-cpu,(double)a->n/a->sample_rate,r.ru_maxrss);
  fflush(stdout);
  SherpaOnnxDestroyOfflineTtsGeneratedAudio(a);
 }
 SherpaOnnxDestroyOfflineTts(tts);
}
