// Writes src/generated/ from the contract's OpenAPI file.
//
//   pnpm generate:api            rewrite the files (after the OpenAPI file changed)
//   pnpm generate:api --check    exit 1 if the committed files are stale (a test runs this)
//
// Three files come out:
//
//   schemas.ts     every model of the contract, by orval
//   operations.ts  every operation: method, path, and its request and response types, by orval
//   contract.ts    what orval leaves out: which token and which permission each operation
//                  needs, which ones take an Idempotency-Key, and what each role may do
//
// orval also writes one fetch function per operation. They are not kept: the client in
// src/client.ts is one function over the tables above, so it can pick the token, send the
// Idempotency-Key and turn the error body into one error for all of them.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from 'orval';
import prettier from 'prettier';

const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_DIR = path.resolve(PACKAGE_DIR, '../..');
const SPEC_PATH = path.join(REPO_DIR, 'packages/api-contracts/openapi/tamal.v1.json');
const SPEC_LABEL = path.relative(REPO_DIR, SPEC_PATH).split(path.sep).join('/');
const OUT_DIR = path.join(PACKAGE_DIR, 'src/generated');

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const AUTH_SCHEMES = ['userAuth', 'deviceAuth'];
/** The request bodies src/client.ts knows how to send. */
const BODY_TYPES = ['application/json', 'multipart/form-data'];

// How the contract writes its two wire types (tamal_contracts/common.py). Money is the only
// integer capped at the largest exact integer of a JSON number; a decimal is the only string
// with this pattern.
const CENTAVOS_MAXIMUM = Number.MAX_SAFE_INTEGER;
const DECIMAL_PATTERN = '^-?[0-9]+(\\.[0-9]+)?$';

/** `get_menu_item` -> `getMenuItem`: the name of an operation in TypeScript. */
function operationName(operationId) {
  return operationId.replace(/_+([a-z0-9])/g, (_, letter) => letter.toUpperCase());
}

function bannerLines(info) {
  return [
    `Generated from ${SPEC_LABEL} (contract ${info.version}).`,
    'Do not edit: run `pnpm generate:api`.',
  ];
}

/**
 * Points every money amount and every decimal string at a named schema, so orval gives each
 * one its own branded type instead of `number` and `string`.
 */
function nameWireTypes(spec) {
  const found = { Centavos: 0, DecimalString: 0 };
  const named = (name, node) => {
    found[name] += 1;
    const ref = { $ref: `#/components/schemas/${name}` };
    return node.description === undefined ? ref : { ...ref, description: node.description };
  };
  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk);
    if (node === null || typeof node !== 'object') return node;
    if (node.type === 'integer' && node.maximum === CENTAVOS_MAXIMUM) {
      return named('Centavos', node);
    }
    if (node.type === 'string' && node.pattern === DECIMAL_PATTERN) {
      return named('DecimalString', node);
    }
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, walk(value)]));
  };

  const out = walk(spec);
  for (const [name, count] of Object.entries(found)) {
    if (count === 0) {
      throw new Error(
        `No ${name} found in ${SPEC_LABEL}: tamal_contracts/common.py changed how it writes ` +
          `them. Update the two constants at the top of this script.`,
      );
    }
  }
  out.components.schemas.Centavos = {
    type: 'integer',
    description:
      'Money: an integer number of centavos. 2800 is $28.00. Make one with `centavos()`.',
  };
  out.components.schemas.DecimalString = {
    type: 'string',
    description:
      'A quantity, a unit price, a percentage or a rate: a decimal sent as a string ("1.5"), ' +
      'never through a float. Make one with `decimal()`.',
  };
  return out;
}

/** Who may call each operation, and whether it takes an Idempotency-Key. */
function readAccess(spec) {
  const operations = [];
  for (const [route, item] of Object.entries(spec.paths)) {
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) continue;
      const where = `${method.toUpperCase()} ${route}`;

      const schemes = (operation.security ?? []).flatMap((entry) => Object.keys(entry));
      if (schemes.length > 1 || schemes.some((scheme) => !AUTH_SCHEMES.includes(scheme))) {
        throw new Error(`${where}: expected one of ${AUTH_SCHEMES.join(', ')}, got ${schemes}`);
      }

      const headers = (operation.parameters ?? []).filter((p) => p.in === 'header');
      const unknown = headers.find((p) => p.name.toLowerCase() !== 'idempotency-key');
      if (unknown) {
        throw new Error(`${where}: src/client.ts does not know the header ${unknown.name}`);
      }

      const bodies = Object.keys(operation.requestBody?.content ?? {});
      if (bodies.length > 1 || bodies.some((type) => !BODY_TYPES.includes(type))) {
        throw new Error(`${where}: src/client.ts cannot send ${bodies.join(' or ')}`);
      }

      operations.push({
        name: operationName(operation.operationId),
        auth: schemes[0] ?? null,
        permission: operation['x-permission'] ?? null,
        idempotencyKey: headers.length > 0,
      });
    }
  }
  return operations.sort((a, b) => (a.name < b.name ? -1 : 1));
}

function renderContract(spec) {
  const roles = spec.components.schemas.Role.enum;
  const permissions = spec.components.schemas.Permission.enum;
  const table = spec['x-role-permissions'];
  if (!table || roles.some((role) => !Array.isArray(table[role]))) {
    throw new Error(`${SPEC_LABEL} has no complete x-role-permissions table.`);
  }
  const literal = (value) => JSON.stringify(value);
  const access = readAccess(spec).map(
    (op) =>
      `  ${op.name}: { auth: ${literal(op.auth)}, permission: ${literal(op.permission)}, ` +
      `idempotencyKey: ${literal(op.idempotencyKey)} },`,
  );

  return `/**
${bannerLines(spec.info)
  .map((line) => ` * ${line}`)
  .join('\n')}
 */
import type { OperationName } from './operations';
import type { Permission, Role } from './schemas';

/** The version of the contract these files were generated from. */
export const API_VERSION = ${literal(spec.info.version)};

/** The two bearer tokens of the API: a person's session, and a paired POS device. */
export type AuthScheme = ${AUTH_SCHEMES.map(literal).join(' | ')};

export interface OperationAccess {
  /** The token the call carries. null: it needs none (pairing a device). */
  readonly auth: AuthScheme | null;
  /** \`x-permission\`. null: any login, or any paired device, may call it. */
  readonly permission: Permission | null;
  /** Whether it accepts an \`Idempotency-Key\` header. */
  readonly idempotencyKey: boolean;
}

export const OPERATION_ACCESS = {
${access.join('\n')}
} as const satisfies Record<OperationName, OperationAccess>;

export const ROLES = ${literal(roles)} as const satisfies readonly Role[];

export const PERMISSIONS = ${literal(permissions)} as const satisfies readonly Permission[];

/** What each role may do (\`tamal_contracts.permissions\`). */
export const ROLE_PERMISSIONS = ${literal(
    Object.fromEntries(roles.map((role) => [role, table[role]])),
  )} as const satisfies Record<Role, readonly Permission[]>;

/** What a decimal string looks like on the wire. */
export const DECIMAL_STRING_PATTERN = ${literal(DECIMAL_PATTERN)};
`;
}

/** Runs orval on the spec and returns the two files of its output that are kept. */
async function runOrval(spec) {
  const tmp = await mkdtemp(path.join(tmpdir(), 'tamal-api-client-'));
  try {
    await generate(
      {
        input: { target: nameWireTypes(spec) },
        output: {
          target: path.join(tmp, 'client.ts'),
          schemas: { path: path.join(tmp, 'schemas.ts'), mode: 'single' },
          operationManifest: { path: path.join(tmp, 'operations.ts') },
          client: 'fetch',
          mode: 'single',
          headers: true,
          override: {
            header: () => bannerLines(spec.info),
            operationName: (operation) => operationName(operation.operationId),
            useBrandedTypes: true,
            enumGenerationType: 'union',
          },
        },
      },
      PACKAGE_DIR,
      { throwOnError: true, logLevel: 'warn' },
    );
    return {
      'schemas.ts': await readFile(path.join(tmp, 'schemas.ts'), 'utf8'),
      'operations.ts': await readFile(path.join(tmp, 'operations.ts'), 'utf8'),
    };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/**
 * #870: the guest's routes (the table's token, `Tamal-Receipt-Key`) and the payment provider's
 * webhooks are not the app's. The guest page (docs/tamal/09-pay-at-table.md section 2) calls its
 * routes with its own few fetches, so neither gets an entry here; their models stay in schemas.ts.
 */
const GUEST_SCHEME = 'tableToken';
const WEBHOOKS = '/v1/webhooks/';

function appRoutesOnly(spec) {
  const paths = {};
  for (const [route, item] of Object.entries(spec.paths)) {
    if (route.startsWith(WEBHOOKS)) continue;
    const kept = Object.entries(item).filter(
      ([, operation]) => !(operation.security ?? []).some((entry) => GUEST_SCHEME in entry),
    );
    if (kept.length > 0) paths[route] = Object.fromEntries(kept);
  }
  return { ...spec, paths };
}

async function render() {
  const spec = appRoutesOnly(JSON.parse(await readFile(SPEC_PATH, 'utf8')));
  const files = { ...(await runOrval(spec)), 'contract.ts': renderContract(spec) };
  const out = {};
  for (const [name, text] of Object.entries(files)) {
    const filepath = path.join(OUT_DIR, name);
    const options = await prettier.resolveConfig(filepath);
    out[name] = await prettier.format(text, { ...options, filepath });
  }
  return out;
}

const files = await render();
if (process.argv.includes('--check')) {
  const stale = [];
  for (const [name, text] of Object.entries(files)) {
    const current = await readFile(path.join(OUT_DIR, name), 'utf8').catch(() => null);
    if (current !== text) stale.push(name);
  }
  if (stale.length > 0) {
    console.error(
      `packages/api-client/src/generated is stale (${stale.join(', ')}): run \`pnpm generate:api\``,
    );
    process.exit(1);
  }
} else {
  await mkdir(OUT_DIR, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    await writeFile(path.join(OUT_DIR, name), text, 'utf8');
  }
  console.log(`wrote ${Object.keys(files).join(', ')} to packages/api-client/src/generated`);
}
