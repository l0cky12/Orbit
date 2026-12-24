declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import('./src/index');
  }
  interface Env {
    R2_BUCKET: R2Bucket;
  }
}
