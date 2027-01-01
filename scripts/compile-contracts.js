#!/usr/bin/env node
// Compile Parmint's Solidity contracts with the pinned solc (devDependency).
//
// Testnet/research only: compiling is not an audit and not EVM execution
// testing. This script never deploys anything and needs no secrets.
//
// Usage:
//   node scripts/compile-contracts.js                 # compile + report
//   node scripts/compile-contracts.js --artifacts     # + write build/contracts/*.json
//   node scripts/compile-contracts.js --artifacts out # + write out/*.json
//   node scripts/compile-contracts.js --strict-warnings
//
// Exit code is non-zero on any compiler error (and on warnings with
// --strict-warnings). Source keys are repo-relative paths so contract
// metadata never embeds absolute local paths.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import solc from 'solc';

export const CONTRACT_FILES = [
  'contracts/Stablecoin.sol',
  'contracts/ReserveAttestation.sol',
];
export const OPTIMIZER_RUNS = 200;
export const EVM_VERSION = 'cancun'; // solc 0.8.26 default, pinned explicitly
export const MAX_RUNTIME_BYTES = 24_576; // EIP-170 deployed-code limit

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Compile both contracts via the standard-JSON interface.
 * Returns { version, errors, warnings, contracts } where contracts is a list of
 * { file, name, abi, bytecode, deployedBytecode, bytecodeBytes,
 *   deployedBytecodeBytes } (bytecode hex without 0x prefix).
 */
export function compileContracts({ root = repoRoot } = {}) {
  const sources = {};
  for (const file of CONTRACT_FILES) {
    sources[file] = { content: readFileSync(join(root, file), 'utf8') };
  }
  const input = {
    language: 'Solidity',
    sources,
    settings: {
      evmVersion: EVM_VERSION,
      optimizer: { enabled: true, runs: OPTIMIZER_RUNS },
      outputSelection: {
        '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] },
      },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const diagnostics = output.errors ?? [];
  const errors = diagnostics.filter((d) => d.severity === 'error');
  const warnings = diagnostics.filter((d) => d.severity !== 'error');

  const contracts = [];
  for (const [file, byName] of Object.entries(output.contracts ?? {})) {
    for (const [name, compiled] of Object.entries(byName)) {
      const bytecode = compiled.evm.bytecode.object;
      const deployedBytecode = compiled.evm.deployedBytecode.object;
      contracts.push({
        file,
        name,
        abi: compiled.abi,
        bytecode,
        deployedBytecode,
        bytecodeBytes: bytecode.length / 2,
        deployedBytecodeBytes: deployedBytecode.length / 2,
      });
    }
  }
  contracts.sort((a, b) => a.name.localeCompare(b.name));
  return { version: solc.version(), errors, warnings, contracts };
}

function parseArgs(argv) {
  const opts = { artifactsDir: null, strictWarnings: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--artifacts') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        opts.artifactsDir = next;
        i++;
      } else {
        opts.artifactsDir = 'build/contracts';
      }
    } else if (arg === '--strict-warnings') {
      opts.strictWarnings = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/compile-contracts.js [--artifacts [dir]] [--strict-warnings]',
      );
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { version, errors, warnings, contracts } = compileContracts();

  console.log(
    `solc ${version} · optimizer ${OPTIMIZER_RUNS} runs · evm ${EVM_VERSION}`,
  );
  for (const d of [...errors, ...warnings]) {
    console.log(d.formattedMessage.trimEnd());
  }
  for (const c of contracts) {
    console.log(
      `OK ${c.file}:${c.name} — creation bytecode ${c.bytecodeBytes} bytes, ` +
        `deployed ${c.deployedBytecodeBytes} bytes (EIP-170 limit ${MAX_RUNTIME_BYTES}), ` +
        `${c.abi.length} ABI entries`,
    );
  }
  console.log(
    `RESULT errors=${errors.length} warnings=${warnings.length} contracts=${contracts.length}`,
  );

  if (errors.length > 0) process.exit(1);
  if (opts.strictWarnings && warnings.length > 0) process.exit(1);

  if (opts.artifactsDir) {
    const outDir = resolve(repoRoot, opts.artifactsDir);
    mkdirSync(outDir, { recursive: true });
    for (const c of contracts) {
      const artifact = {
        contractName: c.name,
        sourceName: c.file,
        compiler: { version, optimizerRuns: OPTIMIZER_RUNS, evmVersion: EVM_VERSION },
        abi: c.abi,
        bytecode: `0x${c.bytecode}`,
        deployedBytecode: `0x${c.deployedBytecode}`,
        note: 'Parmint testnet/research artifact. Unaudited; do not deploy to mainnet.',
      };
      const path = join(outDir, `${c.name}.json`);
      writeFileSync(path, `${JSON.stringify(artifact, null, 2)}\n`);
      console.log(`wrote ${path}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
