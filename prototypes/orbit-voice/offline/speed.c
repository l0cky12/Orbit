// Times the C library that Skydocked uses. Run it from a model folder with the lines to speak on standard input:
//   speed THREADS kokoro|kokoro-8bit|piper|kitten TRIAL KITTEN_SPEAKER SPEED
#include "c-api.h"
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include <sys/resource.h>
#include <string.h>
double seconds(clockid_t id){
 struct timespec t; clock_gettime(id,&t);return t.tv_sec+t.tv_nsec/1e9;
}
int main(int argc,char **argv){
 SherpaOnnxOfflineTtsConfig config={0};
 config.model.provider="cpu";
 config.model.num_threads=atoi(argv[1]);
 int vits = !strcmp(argv[2],"piper");
 if(!strcmp(argv[2],"kitten")){
  config.model.kitten.model="model.int8.onnx";config.model.kitten.tokens="tokens.txt";config.model.kitten.data_dir="espeak-ng-data";config.model.kitten.voices="voices.bin";
 }else if(vits){
  config.model.vits.model="en_US-kristin-medium.onnx";config.model.vits.tokens="tokens.txt";config.model.vits.data_dir="espeak-ng-data";
 }else{
  config.model.kokoro.model=!strcmp(argv[2],"kokoro") ? "model.onnx" : "model.int8.onnx";
  config.model.kokoro.tokens="tokens.txt";config.model.kokoro.data_dir="espeak-ng-data";config.model.kokoro.voices="voices.bin";config.model.kokoro.lang="en-us";
 }
 double t=seconds(CLOCK_MONOTONIC);
 const SherpaOnnxOfflineTts *tts=SherpaOnnxCreateOfflineTts(&config);
 if(!tts)return 1;
 double load=seconds(CLOCK_MONOTONIC)-t;
 char line[8192];
 for(int i=0;fgets(line,sizeof(line),stdin);i++){
  line[strcspn(line,"\n")]=0;
  SherpaOnnxGenerationConfig g={0};g.sid=!strcmp(argv[2],"kitten")?atoi(argv[4]):vits?0:3;g.silence_scale=.2;g.speed=atof(argv[5]);
  t=seconds(CLOCK_MONOTONIC);double cpu=seconds(CLOCK_PROCESS_CPUTIME_ID);
  const SherpaOnnxGeneratedAudio *a=SherpaOnnxOfflineTtsGenerateWithConfig(tts,line,&g,NULL,NULL);
  if(!a||a->n<=0)return 2;
  if(i==0) fprintf(stderr,"%s rate=%d\n",argv[2],a->sample_rate);
  struct rusage r; getrusage(RUSAGE_SELF,&r);
  printf("%s,%s,%s,%d,%.4f,%.4f,%.4f,%.4f,%ld\n",argv[2],argv[1],argv[3],i,load,seconds(CLOCK_MONOTONIC)-t,seconds(CLOCK_PROCESS_CPUTIME_ID)-cpu,(double)a->n/a->sample_rate,r.ru_maxrss);
  fflush(stdout);
  SherpaOnnxDestroyOfflineTtsGeneratedAudio(a);
 }
 SherpaOnnxDestroyOfflineTts(tts);
}
