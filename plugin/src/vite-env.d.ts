/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_TAPBACK_HOSTED_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
