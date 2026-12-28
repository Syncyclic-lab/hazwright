// Builds the phone test version into web/dist. Run it with `npm run phone:build`.
import { execSync } from 'node:child_process';

const run = (command) => execSync(command, { stdio: 'inherit' });

run('cargo build --release --target wasm32-unknown-unknown --manifest-path web/engine/Cargo.toml');
run('wasm-bindgen --target web --out-dir web/pkg web/engine/target/wasm32-unknown-unknown/release/hazwright_web.wasm');
run('npx tsc -p web');
run('npx vite build web --emptyOutDir');
