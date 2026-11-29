declare module "@opennextjs/cloudflare" {
  type CloudflareContext = {
    env: Record<string, unknown>;
    ctx?: ExecutionContext;
    cf?: Record<string, unknown>;
  };
  export function getCloudflareContext(): CloudflareContext;
}
