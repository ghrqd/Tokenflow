import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
// Only ship the two public assets copied explicitly by the build.
export default defineConfig({ base: './', publicDir: false, envDir: false, plugins: [react()] })
