import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// #433, ADR-0215 D39. A new local dependency must join this list, so every helper
// generation can reach is checked too. Never execute a job or a provider in this test.
const entryPoint = './claude-generation.js';
const provider = './claude-provider.js';
const generation = [entryPoint, provider];
const allowedImports = new Map([
  [
    '@buddha/db',
    [
      'claimClaudeRetry',
      'claudeCallsStopped',
      'clockTimestamp',
      'enqueueAdminAlert',
      'enqueueGenerationFailure',
      'URGENT_DRAFT_VERSION_SUFFIX',
      'getReleaseSettings',
      'loadSemanticInput',
      'loadSeriesPlanInput',
      'recordSeriesPlanInputs',
      'saveSeriesIdeas',
      'lockArticleApprovals',
      'lockSemanticSettlement',
      'planIssueDraft',
      'readArticleReceipt',
      'reserveIssueDraft',
      'settleClaudeOutage',
      'finishIssueDraft',
      'draftSlotAvailable',
      'readAutoGenerationCategories',
      'schema',
    ],
  ],
  [
    '@buddha/shared',
    [
      'CATEGORY_SLUG_MAX',
      'CATEGORY_SLUG_PATTERN',
      'CLAUDE_GENERATION_SETTINGS',
      'DRAFT_FALLBACK_SOURCES_MAX',
      'INT4_MAX',
      'MARKET_TITLE_MAX',
      'TAG_NAME_MAX',
      'reviewedGenerationText',
      'hasGenerationPhone',
      'hasGenerationCredential',
      'seriesPlanText',
      'isSportsText',
      'issueDraftCandidateSchema',
      'seriesIdeaSchema',
      'normalizeIssueDraftText',
      'issueDraftOutputSchema',
      'RELEASE_SETTINGS',
      'SEMANTIC_WARNINGS',
      'SPORTS_CATEGORY_SLUG',
    ],
  ],
  ['drizzle-orm', ['and', 'desc', 'eq', 'gte', 'lt', 'sql']],
  ['@buddha/shared/public-http', ['publicUrl']],
  ['node:crypto', ['randomUUID']],
]);

const sourceName = (path: string) => path.replace(/^\.\//, '').replace(/\.js$/, '.ts');

function source(path: string) {
  const file = sourceName(path);
  return ts.createSourceFile(
    file,
    readFileSync(new URL(file, import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
}

// A wrapper could use the same local name and preserve the exact dispatch calls.
// Require the value import from the entry point that this test actually scans.
function importsGeneration(file: ts.SourceFile): boolean {
  return file.statements.some((node) => {
    if (
      !ts.isImportDeclaration(node) ||
      !ts.isStringLiteral(node.moduleSpecifier) ||
      node.moduleSpecifier.text !== entryPoint ||
      node.importClause?.isTypeOnly
    )
      return false;
    const names = node.importClause?.namedBindings;
    return (
      !!names &&
      ts.isNamedImports(names) &&
      names.elements.some(
        (item) =>
          !item.isTypeOnly && !item.propertyName && item.name.text === 'runClaudeGeneration',
      )
    );
  });
}

function allowedImport(node: ts.ImportDeclaration) {
  const clause = node.importClause;
  if (clause?.isTypeOnly) return true;
  if (!ts.isStringLiteral(node.moduleSpecifier)) return false;
  const name = node.moduleSpecifier.text;
  if (generation.includes(name) || name === 'zod') return true;
  const bindings = clause?.namedBindings;
  if (!bindings || clause.name || !ts.isNamedImports(bindings)) return false;
  const allowed = allowedImports.get(name);
  // Forbid aliases as well as namespace imports so schema and sql stay identifiable.
  if (!allowed) return false;
  return bindings.elements.every(
    (item) => item.isTypeOnly || (!item.propertyName && allowed.includes(item.name.text)),
  );
}

// A projection, filter or FROM fragment can read any table. Review the whole
// expression, including its interpolations, whenever the budget SQL changes.
const budgetLock = "sql`SELECT pg_advisory_xact_lock(hashtext('buddha:claude-spend'), 0)`";
const budgetSql = new Set([
  budgetLock,
  'sql`coalesce(${runs.costUsdE7}, ${runs.reservedUsdE7})`',
  'sql<string>`coalesce(sum(${spend}) filter (where ${runs.startedAt} >= ${startDay.toISOString()}::timestamptz ' +
    'and ${runs.startedAt} < ${endDay.toISOString()}::timestamptz), 0)::text`',
  'sql<string>`coalesce(sum(${spend}), 0)::text`',
  'sql`${runs.reservedUsdE7} > 0`',
]);

// Inspect the property itself so aliases and destructuring cannot hide a query or fetch.
// The only permitted table is the run log. No other source, join or raw client.
function forbiddenMemberAccess(node: ts.Node): boolean {
  let key: ts.Node;
  if (ts.isPropertyAccessExpression(node)) {
    key = node.name;
  } else if (ts.isElementAccessExpression(node)) {
    key = node.argumentExpression;
    if (!ts.isStringLiteralLike(key)) {
      // The only variable keys here select daily/monthly figures and the limits of a kind.
      // A handle can have any name, so reader[key] cannot be cleared by spelling alone.
      return (
        !ts.isNumericLiteral(key) &&
        !['total![period]', 'budget[period]', 'CLAUDE_LIMITS[task.kind]'].includes(node.getText())
      );
    }
  } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    key = node.propertyName ?? node.name;
    if (ts.isComputedPropertyName(key)) return true;
  } else return false;

  if (!ts.isIdentifier(key) && !ts.isStringLiteralLike(key)) return false;
  if (
    ['query', '$client', '$count', 'delete', 'raw', 'fetch'].includes(key.text) ||
    /Join(Lateral)?$/.test(key.text)
  )
    return true;
  if (!['from', 'insert', 'update', 'execute'].includes(key.text)) return false;
  const call = node.parent;
  if (!ts.isCallExpression(call) || call.expression !== node || call.arguments.length !== 1)
    return true;
  return call.arguments[0]!.getText() !== (key.text === 'execute' ? budgetLock : 'runs');
}

// The full registry is a required argument, never a source of keys. Only the
// preceding destructuring of Claude's settings may supply the requested keys.
function approvedSettingsRead(call: ts.CallExpression): boolean {
  const [tx, registry, keys] = call.arguments;
  if (
    call.arguments.length !== 3 ||
    tx?.getText() !== 'tx' ||
    registry?.getText() !== 'RELEASE_SETTINGS' ||
    !keys ||
    !ts.isArrayLiteralExpression(keys)
  )
    return false;
  const names = keys.elements.map((item) => item.getText()).join(', ');
  if (names !== 'enabled, model, dailyUsd, monthlyUsd' && names !== 'dailyUsd, monthlyUsd')
    return false;
  const read = ts.findAncestor(call, ts.isVariableStatement);
  if (!read || !ts.isBlock(read.parent)) return false;
  const statements = read.parent.statements;
  return (
    statements[statements.indexOf(read) - 1]?.getText() ===
    `const { ${names} } = CLAUDE_GENERATION_SETTINGS;`
  );
}

// The outbox result contains admin IDs. Only a discarded, awaited budget alert
// is permitted. No additional properties or spreads can override its audience.
function approvedBudgetAlert(call: ts.CallExpression): boolean {
  if (!ts.isAwaitExpression(call.parent) || !ts.isExpressionStatement(call.parent.parent))
    return false;
  const [tx, input] = call.arguments;
  if (
    call.arguments.length !== 2 ||
    tx?.getText() !== 'tx' ||
    !input ||
    !ts.isObjectLiteralExpression(input)
  )
    return false;
  const fields = input.properties.map((property) => property.name?.getText() ?? property.getText());
  return (
    fields.join(',') ===
      'type,eventKey,urgency,params,...(budget.fake ? { recipients: [] } : {})' &&
    input.properties[0]?.getText() === "type: 'claude_budget_limit'" &&
    input.properties[2]?.getText() === "urgency: 'regular'"
  );
}

function forbiddenHelperUse(node: ts.Identifier): boolean {
  const call = node.parent;
  switch (node.text) {
    case 'RELEASE_SETTINGS':
      return (
        !ts.isCallExpression(call) ||
        call.expression.getText() !== 'getReleaseSettings' ||
        call.arguments[1] !== node
      );
    case 'getReleaseSettings':
      return !ts.isCallExpression(call) || call.expression !== node || !approvedSettingsRead(call);
    case 'loadSemanticInput':
    case 'lockSemanticSettlement': {
      const load = node.text === 'loadSemanticInput';
      return (
        node.getSourceFile().fileName !== sourceName(entryPoint) ||
        !ts.isCallExpression(call) ||
        call.expression !== node ||
        call.arguments.length !== 2 ||
        call.arguments[0]?.getText() !== 'tx' ||
        call.arguments[1]?.getText() !== (load ? 'input.runId' : 'runId') ||
        !ts.isAwaitExpression(call.parent) ||
        ts.findAncestor(call, ts.isFunctionDeclaration)?.name?.text !== (load ? 'admit' : 'run')
      );
    }
    case 'loadSeriesPlanInput':
    case 'recordSeriesPlanInputs':
    case 'saveSeriesIdeas':
    case 'planIssueDraft':
    case 'reserveIssueDraft':
    case 'draftSlotAvailable':
    case 'finishIssueDraft':
    case 'readArticleReceipt':
    case 'claudeCallsStopped':
    case 'claimClaudeRetry': {
      const allowed = {
        loadSeriesPlanInput: ['tx', 'input.runId', 'input.trigger'],
        recordSeriesPlanInputs: ['tx', 'input.runId', 'weekly.approvalIds'],
        saveSeriesIdeas: ['tx', 'runId', 'reply.ideas'],
        planIssueDraft: ['tx', 'drafting.observation', 'options.fake'],
        reserveIssueDraft: ['tx', 'input.runId', 'plan'],
        draftSlotAvailable: ['tx', 'budget.at', 'options.fake'],
        finishIssueDraft: ['tx', 'runId', 'candidate'],
        // An article's own latest run, and whether the provider answers. No content.
        readArticleReceipt: ['tx', 'task.itemId'],
        claudeCallsStopped: ['tx', 'budget.at', 'options.fake', 'options.behind?.()'],
        claimClaudeRetry: ['tx', 'budget.at', 'options.fake'],
      }[node.text];
      return (
        node.getSourceFile().fileName !== sourceName(entryPoint) ||
        !ts.isCallExpression(call) ||
        call.expression !== node ||
        call.arguments.length !== allowed.length ||
        !call.arguments.every((arg, i) => arg.getText() === allowed[i]) ||
        !ts.isAwaitExpression(call.parent) ||
        ts.findAncestor(call, ts.isFunctionDeclaration)?.name?.text !==
          (node.text === 'finishIssueDraft' || node.text === 'saveSeriesIdeas' ? 'run' : 'admit')
      );
    }
    case 'lockArticleApprovals':
      return (
        !ts.isCallExpression(call) ||
        call.expression !== node ||
        call.arguments.length !== 3 ||
        call.arguments[0]?.getText() !== 'tx' ||
        call.arguments[1]?.getText() !== 'task.approvalIds' ||
        call.arguments[2]?.getText() !== 'task.itemId' ||
        !ts.isAwaitExpression(call.parent) ||
        ts.findAncestor(call, ts.isFunctionDeclaration)?.name?.text !== 'admit'
      );
    // Only how the call ended. It answers whether an outage is open.
    case 'settleClaudeOutage':
      return (
        node.getSourceFile().fileName !== sourceName(entryPoint) ||
        !ts.isCallExpression(call) ||
        call.expression !== node ||
        call.arguments[0]?.getText() !== 'tx' ||
        !call.arguments[1] ||
        !ts.isObjectLiteralExpression(call.arguments[1]) ||
        call.arguments[1].properties.map((field) => field.name?.getText()).join(',') !==
          'fake,startedAt,finishedAt,failure,scheduled' ||
        ts.findAncestor(call, ts.isFunctionDeclaration)?.name?.text !== 'run'
      );
    // The failure helper reads only the run and its issue urgency and
    // returns no receipt, recipient, content or other data to generation.
    case 'enqueueGenerationFailure':
      return (
        node.getSourceFile().fileName !== sourceName(entryPoint) ||
        !ts.isCallExpression(call) ||
        call.expression !== node ||
        call.arguments.map((arg) => arg.getText()).join(',') !==
          'tx,runId,failureReason,urgentRequest' ||
        !ts.isAwaitExpression(call.parent) ||
        !ts.isExpressionStatement(call.parent.parent) ||
        ts.findAncestor(call, ts.isFunctionDeclaration)?.name?.text !== 'run'
      );
    case 'enqueueAdminAlert':
      return !ts.isCallExpression(call) || call.expression !== node || !approvedBudgetAlert(call);
    default:
      return false;
  }
}

function violations(file: ts.SourceFile) {
  const found: string[] = [];
  function visit(node: ts.Node) {
    const reject = () => {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
      found.push(`${file.fileName}:${line + 1} ${node.getText(file)}`);
    };
    if (ts.isImportDeclaration(node)) {
      if (!allowedImport(node)) reject();
      return;
    }
    if (
      ts.isImportEqualsDeclaration(node) ||
      (ts.isIdentifier(node) && forbiddenHelperUse(node)) ||
      forbiddenMemberAccess(node) ||
      (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly)
    )
      reject();

    // No other tagged templates or indirect access to the sql builder and its helpers.
    if (
      ts.isTaggedTemplateExpression(node) &&
      !budgetSql.has(node.getText(file).replace(/\s+/g, ' '))
    )
      reject();
    if (
      ts.isIdentifier(node) &&
      node.text === 'sql' &&
      !(ts.isTaggedTemplateExpression(node.parent) && node.parent.tag === node)
    )
      reject();

    // The table name checked above must still refer to the original run log.
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'runs' &&
      !(ts.isVariableDeclaration(node) && node.initializer?.getText(file) === 'schema.claudeRuns')
    )
      reject();

    // Restrict the database namespace as a value (including destructuring).
    // Ignore unrelated property names in model.schema and the provider's JSON format.
    if (ts.isIdentifier(node) && node.text === 'schema') {
      const parent = node.parent;
      const property =
        (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) &&
        parent.name === node;
      const runTable = ts.isPropertyAccessExpression(parent) && parent.name.text === 'claudeRuns';
      if (!property && !runTable) reject();
    }
    // Only the provider may take fetch as a value, as the immediate callee
    // below. An alias would move the URL outside this check.
    if (
      ts.isIdentifier(node) &&
      node.text === 'fetch' &&
      !ts.isPropertySignature(node.parent) &&
      !ts.isTypeQueryNode(node.parent)
    )
      reject();
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword || callee.getText(file) === 'require')
        reject();
      if (callee.getText(file) === '(options.fetch ?? fetch)') {
        const url = node.arguments[0];
        if (
          file.fileName !== sourceName(provider) ||
          !url ||
          !ts.isStringLiteralLike(url) ||
          url.text !== 'https://api.anthropic.com/v1/messages'
        )
          reject();
        // Skip only the reviewed callee, still inspect every argument.
        node.arguments.forEach(visit);
        return;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return found;
}

const generationGate = "job.queueName === 'generation' || job.name === JOB_NAMES.claudeGenerate";

// Check the actual returned processor. Generation must be its first branch and
// terminate there. The rest of the handler registry is not on that execution path.
function generationDispatch(file: ts.SourceFile) {
  const factory = file.statements
    .filter(ts.isFunctionDeclaration)
    .find((node) => node.name?.text === 'createProcessor');
  const processor = factory?.body?.statements.find(ts.isReturnStatement)?.expression;
  if (!factory || !processor || !ts.isArrowFunction(processor) || !ts.isBlock(processor.body))
    return false;
  const body = processor.body;
  const gate = body.statements[0];
  if (
    !gate ||
    !ts.isIfStatement(gate) ||
    gate.expression.getText() !== generationGate ||
    !ts.isBlock(gate.thenStatement)
  )
    return false;
  const branch = gate.thenStatement;
  const last = branch.statements.at(-1);
  if (
    !last ||
    !ts.isTryStatement(last) ||
    last.tryBlock.statements.at(-1)?.kind !== ts.SyntaxKind.ReturnStatement ||
    last.catchClause?.block.statements.at(-1)?.kind !== ts.SyntaxKind.ThrowStatement
  )
    return false;

  const calls: string[] = [];
  function record(node: ts.Node) {
    if (node === body) return record(branch);
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const name = node.expression.getText();
      if (!ts.isNewExpression(node) || name !== 'UnrecoverableError') calls.push(name);
    }
    ts.forEachChild(node, record);
  }
  record(factory);
  return calls;
}

describe('generation authority (#433)', () => {
  it('keeps the article argument exclusive to the in-memory collector entry point', () => {
    const file = source(entryPoint);
    const calls: string[][] = [];
    function inspect(node: ts.Node) {
      if (ts.isIdentifier(node) && node.text === 'run') {
        const owner = ts.findAncestor(node, ts.isFunctionDeclaration);
        if (ts.isFunctionDeclaration(node.parent)) {
          expect(
            node.parent.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
          ).toBeFalsy();
        } else {
          if (!ts.isCallExpression(node.parent) || node.parent.expression !== node) {
            throw new Error('Shared Claude runner must be called directly');
          }
          calls.push([
            owner?.name?.text ?? '',
            ...node.parent.arguments.map((arg) => arg.getText()),
          ]);
        }
      }
      ts.forEachChild(node, inspect);
    }
    inspect(file);
    expect(calls).toEqual([
      ['runClaudeGeneration', 'db', 'input', 'options'],
      ['runArticleClassification', 'db', 'input', 'options', 'task'],
      [
        'runIssueDraft',
        'db',
        "{ runId, kind: 'draft', trigger: 'scheduled' }",
        'options',
        'undefined',
        'drafting',
      ],
    ]);
  });

  it('only validates and runs generation in the shared worker dispatcher', () => {
    const file = source('./index.js');
    expect(importsGeneration(file)).toBe(true);
    expect(generationDispatch(file)).toEqual([
      'withMarketMakerRecall',
      'claudeGenerationJobDataSchema.safeParse',
      'runClaudeGeneration',
    ]);
  });

  it('checks setup and preceding branches but skips unrelated handler dispatch', () => {
    const dispatch = (before = '', setup = '', exit = 'return result;') => {
      const text = `function createProcessor() {
        ${setup}
        return async (job) => {
          ${before}
          if (${generationGate}) {
            try { const result = await runClaudeGeneration(); ${exit} }
            catch (error) { throw error; }
          }
          return unrelatedHandler(job);
        };
      }`;
      return generationDispatch(
        ts.createSourceFile('index.ts', text, ts.ScriptTarget.Latest, true),
      );
    };
    expect(dispatch()).toEqual(['runClaudeGeneration']);
    expect(dispatch("if (job.queueName === 'generation') await openMarket(context.db);")).toBe(
      false,
    );
    expect(dispatch('', 'finalizeMarket(context.db);')).toContain('finalizeMarket');
    expect(dispatch('', '', '')).toBe(false);
  });

  it.each([
    "import { runClaudeGeneration } from './wrapper.js'",
    "import { runOther as runClaudeGeneration } from './claude-generation.js'",
    "import type { runClaudeGeneration } from './claude-generation.js'",
  ])('rejects dispatcher substitution: %s', (code) => {
    expect(
      importsGeneration(ts.createSourceFile('index.ts', code, ts.ScriptTarget.Latest, true)),
    ).toBe(false);
  });

  it.each(generation)('limits %s to generation data, budget alerts and the provider', (path) => {
    expect(violations(source(path))).toEqual([]);
  });

  it.each([
    'getReleaseSettings(tx, RELEASE_SETTINGS, [...RELEASE_SETTINGS.values()])',
    'const all = RELEASE_SETTINGS; all.values()',
    'const read = getReleaseSettings; read(tx, registry, settings)',
    'const read = lockArticleApprovals',
    'const write = finishIssueDraft',
    'const write = enqueueGenerationFailure',
    'async function run() { await enqueueGenerationFailure(tx, runId, reply, urgentRequest) }',
    'async function run() { return await enqueueGenerationFailure(tx, runId, failureReason, urgentRequest) }',
    'async function admit() { await enqueueGenerationFailure(tx, runId, failureReason, urgentRequest) }',
    'async function run() { await finishIssueDraft(tx, runId, input) }',
    'async function admit() { await reserveIssueDraft(tx, input.runId, input) }',
    'async function admit() { await planIssueDraft(tx, input.observation, options.fake) }',
    'async function admit() { await loadSeriesPlanInput(tx, input.runId, "scheduled") }',
    'async function run() { await saveSeriesIdeas(tx, runId, input.ideas) }',
    'const read = loadSemanticInput',
    'const settle = lockSemanticSettlement',
    'async function admit() { await loadSemanticInput(tx, input.marketId) }',
    'async function admit() { await lockSemanticSettlement(tx, runId) }',
    'async function run() { await loadSemanticInput(tx, input.runId) }',
    'async function run() { await lockSemanticSettlement(tx, id) }',
    'async function run() { lockSemanticSettlement(tx, runId) }',
    'await lockArticleApprovals(tx, task.approvalIds, task.itemId)',
    'async function admit() { await lockArticleApprovals(tx, input.approvalIds, task.itemId) }',
    'async function admit() { await lockArticleApprovals(tx, task.approvalIds, input.runId) }',
    'async function admit() { lockArticleApprovals(tx, task.approvalIds, task.itemId) }',
    'async function admit() { await readArticleReceipt(tx, input.itemId) }',
    'async function run() { await readArticleReceipt(tx, task.itemId) }',
    'async function run() { await settleClaudeOutage(tx, call) }',
    'async function run() { await settleClaudeOutage(tx, { fake, startedAt, finishedAt, failure, scheduled, title }) }',
    'const dailyUsd = operationalSetting; const monthlyUsd = other; const values = await getReleaseSettings(tx, RELEASE_SETTINGS, [dailyUsd, monthlyUsd])',
    'const send = enqueueAdminAlert; await send(tx, alert)',
    "await enqueueAdminAlert(tx, { type: 'ledger_failure' })",
  ])('limits generation data helpers: %s', (code) => {
    expect(
      violations(ts.createSourceFile(sourceName(entryPoint), code, ts.ScriptTarget.Latest, true)),
    ).not.toEqual([]);
  });

  it.each([
    ['await enqueueAdminAlert', 'const recipients = await enqueueAdminAlert'],
    ["type: 'claude_budget_limit'", "type: 'other_alert'"],
    ['{ recipients: [] }', '{ recipients: [id] }'],
  ])('rejects broadening a real budget alert: %s', (before, after) => {
    const file = source(entryPoint);
    const changed = file.text.replace(before, after);
    expect(
      violations(ts.createSourceFile(file.fileName, changed, ts.ScriptTarget.Latest, true)),
    ).not.toEqual([]);
  });

  it.each([
    "fetch('/api/v1/orders')",
    'const send = options.fetch ?? fetch; await send(url)',
    'const send = fetch; await send(url)',
    'const { fetch: send } = globalThis; await send(url)',
    "const send = globalThis['fetch']; await send(url)",
    "(options.fetch ?? fetch)('https://example.org/')",
    "(options.fetch ?? fetch)('https://api.anthropic.com/v1/messages', { body: db.query.user.findMany() })",
  ])('rejects unsafe provider calls: %s', (code) => {
    expect(
      violations(ts.createSourceFile(sourceName(provider), code, ts.ScriptTarget.Latest, true)),
    ).not.toEqual([]);
  });

  it.each([
    'db.select().from(schema.collectedItems)',
    'db.select().from(schema.calendarEvents)',
    "import { openMarket } from './market-open.js'",
    "import { generate } from './unreviewed-helper.js'",
    "export * from './market-finalize.js'",
    "import { placeOrder as submit } from '@buddha/db'",
    "import { approveMarketJudgement } from '@buddha/db'",
    "import { recordLedgerEntry } from '@buddha/db'",
    "import * as db from '@buddha/db'",
    "await import('./market-resolve.js')",
    'db.query.user.findMany()',
    'tx.query.ledgerEntries.findMany()',
    "const tables = db['query']; tables.orders.findFirst()",
    'const { query: tables } = tx; tables.approvalRequests.findMany()',
    'const { query } = db; query.positions.findMany()',
    "const key = 'query'; tx[key].ledgerAccounts.findMany()",
    "const reader = db; const key = 'query'; const tables = reader[key]; await tables.orders.findMany()",
    'function read(handle: Tx, key: string) { return handle[key].user.findMany() }',
    'const reader = db; reader.query.user.findFirst()',
    'db.$client.query(statement)',
    'tx.select({ n: sql`count(*)` }).from(sql`orders`)',
    'tx.select({ n: sql<number>`(select count(*) from orders)` }).from(runs)',
    'tx.select().from(runs).where(sql`${runs.reservedUsdE7} > 0 and exists (select 1 from orders)`)',
    'const fragment = sql; tx.select({ n: fragment`count(*)` }).from(runs)',
    "const name = sql.identifier('orders')",
    'tx.select().from(orders)',
    'function read(runs: Table) { return tx.select().from(runs) }',
    'const runs = ledgerEntries; tx.select().from(runs)',
    'tx.$count(orders)',
    "tx.select()['from'](ledgerEntries)",
    'const read = tx.select().from; read(positions)',
    'const { from: read } = tx.select(); read(orders)',
    'tx.select().from(runs).leftJoin(orders, condition)',
    'const raw = sql.raw; raw(statement)',
    'const { orders } = schema',
    'tx.update(schema.markets)',
    "sql.raw('UPDATE markets SET status = 1')",
    "tx['execute'](statement)",
    'tx.execute(sql`DELETE FROM orders`)',
  ])('rejects %s', (code) => {
    expect(
      violations(ts.createSourceFile('helper.ts', code, ts.ScriptTarget.Latest, true)),
    ).not.toEqual([]);
  });
});
