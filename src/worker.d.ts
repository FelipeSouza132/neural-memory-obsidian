/** Módulo empacotado como texto pelo build (ver esbuild.config.mjs). */
declare module 'worker:*' {
  const source: string;
  export default source;
}
