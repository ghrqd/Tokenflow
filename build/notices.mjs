import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'

for (const asset of ['mark.svg', 'icon.png']) copyFileSync('public/' + asset, 'dist/' + asset)

const licenses = ['react', 'react-dom', 'lucide-react', '@fontsource-variable/inter',
  '@fontsource-variable/manrope', 'papaparse'].map(pkg =>
    pkg + '\n\n' + readFileSync('node_modules/' + pkg + '/LICENSE', 'utf8'))
const mit = licenses[0].slice(licenses[0].indexOf('Permission is hereby granted'))
licenses.push('@lobehub/icons-static-svg\nhttps://github.com/lobehub/lobe-icons\nMIT License\nCopyright (c) LobeHub\n\n' + mit)
writeFileSync('dist/ThirdPartyNotices.txt', licenses.join('\n\n--------\n\n'))
