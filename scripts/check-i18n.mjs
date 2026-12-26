import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const projectRoot = process.cwd();
const dictionaryDir = path.join(projectRoot, "src/yanfield/lib/i18n/en");
const DICT_ENTRY = /^\s*"((?:[^"\\]|\\.)*)"\s*:/gm;
const SOURCE_EXT = /\.(ts|tsx)$/;
const CJK_RANGE = /[\u3400-\u9fff]/;

const flags = new Set(process.argv.slice(2));
const wantJson = flags.has("--json");
const wantUnusedList = flags.has("--report-unused");
const wantLocations = flags.has("--with-locations") || flags.has("--locations");

function decodeLiteral(raw) {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return null;
  }
}

/* 1. 收集英词典键（记录所属文件、文件内重复） */
const dictionaryKeys = new Map();
const duplicateKeys = [];
for (const fileName of fs.readdirSync(dictionaryDir)) {
  if (!fileName.endsWith(".ts")) continue;
  const content = fs.readFileSync(path.join(dictionaryDir, fileName), "utf8");
  const seenInFile = new Set();
  for (const match of content.matchAll(DICT_ENTRY)) {
    const key = decodeLiteral(match[1]);
    if (key === null) continue;
    if (seenInFile.has(key)) duplicateKeys.push(`${fileName}: ${key}`);
    seenInFile.add(key);
    if (!dictionaryKeys.has(key)) dictionaryKeys.set(key, fileName);
  }
}

/* 2. 扫描源码里翻译函数调用的中文词条（TypeScript AST） */
const scanRoots = ["src/yanfield/components", "src/yanfield/app", "client", "src/yanfield/lib"];
const sourceFiles = [];
function collectSources(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectSources(full);
    else if (SOURCE_EXT.test(entry.name)) sourceFiles.push(full);
  }
}
scanRoots.forEach((relative) => collectSources(path.join(projectRoot, relative)));

function normalizePath(value) {
  return value.replace(/\\/g, "/");
}

const i18nDir = normalizePath(path.join(projectRoot, "src/yanfield/lib/i18n"));

function isI18nModule(specifier, fileDir) {
  if (specifier === "@/lib/i18n" || specifier === "@/lib/i18n/core") return true;
  if (specifier.startsWith("@/lib/i18n/")) return true;
  if (specifier === "react") return false;
  if (!specifier.startsWith(".")) return false;
  const resolved = normalizePath(path.resolve(fileDir, specifier)).replace(/\.(ts|tsx|js|jsx)$/, "");
  return resolved === i18nDir || resolved === `${i18nDir}/core` || resolved === `${i18nDir}/index`;
}

function unwrapExpression(node) {
  let current = node;
  while (current) {
    if (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isSatisfiesExpression(current)
    ) {
      current = current.expression;
      continue;
    }
    return current;
  }
  return current;
}

class Scope {
  constructor(parent) {
    this.parent = parent;
    this.bindings = new Map();
  }
  declare(name, binding) {
    if (name) this.bindings.set(name, binding);
  }
  lookup(name) {
    for (let current = this; current; current = current.parent) {
      if (current.bindings.has(name)) return current.bindings.get(name);
    }
    return null;
  }
}

/*
 * 绑定分类：
 *  - translation: 从 i18n 导入的 t（含别名）
 *  - hook: 从 i18n 导入的 useT（含别名）
 *  - namespace: i18n 命名空间导入
 *  - var: 局部变量（按初始化表达式惰性判定）
 *  - param: 函数参数（显式翻译类型，或经第二阶段由真实调用点传播）
 *  - destructured: 解构出的属性（按源对象类型/命名空间判定）
 *  - func: 本地函数声明（用于按调用点传播翻译参数身份）
 *  - other: 已知非翻译函数/普通同名变量，用于遮蔽
 */
function entityNameText(node) {
  if (!node) return "";
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isQualifiedName(node)) return `${entityNameText(node.left)}.${node.right.text}`;
  if (ts.isPropertyAccessExpression(node)) return `${entityNameText(node.expression)}.${node.name.text}`;
  return "";
}

function isUseTExpression(expr, scope, ctx) {
  const source = unwrapExpression(expr);
  if (!source || !ts.isCallExpression(source)) return false;
  const callee = unwrapExpression(source.expression);
  if (!callee) return false;
  if (ts.isIdentifier(callee)) {
    const binding = scope.lookup(callee.text);
    if (binding) return binding.kind === "hook";
    return ctx.useTNames.has(callee.text);
  }
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && ts.isIdentifier(callee.name)) {
    if (callee.name.text !== "useT") return false;
    const binding = scope.lookup(callee.expression.text);
    if (binding) return binding.kind === "namespace";
    return ctx.hookNamespaces.has(callee.expression.text);
  }
  return false;
}

function isUseTReferenceText(text, ctx) {
  const trimmed = text.replace(/\s+/g, "");
  if (!trimmed.includes(".")) return ctx.useTNames.has(trimmed);
  const [head, tail] = trimmed.split(".");
  return tail === "useT" && ctx.hookNamespaces.has(head);
}

function valueIdentifierIsTranslation(binding, ctx, depth = 0) {
  if (!binding || depth > 16) return false;
  if (binding.kind === "translation") return true;
  if (binding.kind === "var" && binding.init) {
    if (isUseTExpression(binding.init, binding.scope, ctx)) return true;
    const init = unwrapExpression(binding.init);
    if (init && ts.isIdentifier(init)) {
      return valueIdentifierIsTranslation(binding.scope.lookup(init.text), ctx, depth + 1);
    }
  }
  return false;
}

function isTranslateTypeNode(typeNode, ctx, seen = new Set(), scope = null) {
  if (!typeNode) return false;
  if (ts.isParenthesizedTypeNode(typeNode)) return isTranslateTypeNode(typeNode.type, ctx, seen, scope);
  if (ts.isUnionTypeNode(typeNode)) {
    return typeNode.types.some((member) => isTranslateTypeNode(member, ctx, seen, scope));
  }
  if (ts.isIntersectionTypeNode(typeNode)) {
    return typeNode.types.some((member) => isTranslateTypeNode(member, ctx, seen, scope));
  }
  if (ts.isTypeOperatorNode(typeNode)) return isTranslateTypeNode(typeNode.type, ctx, seen, scope);
  if (ts.isTypeQueryNode(typeNode)) {
    // 显式 typeof t / typeof tr / typeof ns.t：仅已确认来源的翻译绑定成立，被遮蔽时返回 false。
    const name = entityNameText(typeNode.exprName);
    if (!name) return false;
    if (name.includes(".")) {
      const parts = name.split(".");
      const tail = parts.pop();
      const head = parts.join(".");
      if (tail !== "t") return false;
      if (scope) return resolvesToNamespace(head, scope, ctx);
      return ctx.i18nNamespaces.has(head) || ctx.hookNamespaces.has(head);
    }
    if (scope) {
      const binding = scope.lookup(name);
      if (binding) return valueIdentifierIsTranslation(binding, ctx);
    }
    return ctx.translateValueNames.has(name);
  }
  // 普通函数类型形状 (key: string) => string 不再无条件视为翻译函数（P2-02）。
  // 翻译参数身份由真实调用点传播决定，见 analyzeFile 的第二阶段。
  if (ts.isFunctionTypeNode(typeNode)) return false;
  if (ts.isTypeReferenceNode(typeNode)) {
    const name = entityNameText(typeNode.typeName);
    if (name === "ReturnType" && typeNode.typeArguments && typeNode.typeArguments.length === 1) {
      const inner = typeNode.typeArguments[0];
      if (ts.isTypeQueryNode(inner) && isUseTReferenceText(entityNameText(inner.exprName), ctx)) return true;
    }
    if (ctx.translateTypeNames.has(name)) return true;
    const simple = name.split(".").pop();
    if (simple === "Translate" && (ctx.translateTypeNames.has(simple) || ctx.i18nNamespaces.has(name.split(".")[0]))) return true;
    if (!seen.has(name) && ctx.typeAliases.has(name)) {
      seen.add(name);
      const declScope = ctx.typeAliasScopes.get(name) ?? scope;
      return isTranslateTypeNode(ctx.typeAliases.get(name), ctx, seen, declScope);
    }
  }
  return false;
}

function memberPropertyName(member) {
  if (!member.name) return null;
  if (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name) || ts.isNumericLiteral(member.name)) return member.name.text;
  return null;
}

function typeHasTranslateProperty(typeNode, propName, ctx, seen = new Set(), scope = null) {
  if (!typeNode || !propName) return false;
  if (ts.isParenthesizedTypeNode(typeNode)) return typeHasTranslateProperty(typeNode.type, propName, ctx, seen, scope);
  if (ts.isUnionTypeNode(typeNode) || ts.isIntersectionTypeNode(typeNode)) {
    return typeNode.types.some((member) => typeHasTranslateProperty(member, propName, ctx, seen, scope));
  }
  if (ts.isTypeOperatorNode(typeNode)) return typeHasTranslateProperty(typeNode.type, propName, ctx, seen, scope);
  if (ts.isTypeLiteralNode(typeNode)) {
    for (const member of typeNode.members) {
      if (!ts.isPropertySignature(member) && !ts.isMethodSignature(member)) continue;
      if (memberPropertyName(member) !== propName) continue;
      if (ts.isPropertySignature(member) && isTranslateTypeNode(member.type, ctx, new Set(), scope)) return true;
    }
    return false;
  }
  if (ts.isTypeReferenceNode(typeNode)) {
    return typeHasTranslatePropertyByName(entityNameText(typeNode.typeName), propName, ctx, seen, scope);
  }
  return false;
}

function typeHasTranslatePropertyByName(rawName, propName, ctx, seen, scope) {
  if (!rawName) return false;
  const simple = rawName.includes(".") ? rawName.split(".").pop() : rawName;
  const key = ctx.interfaces.has(rawName) || ctx.typeAliases.has(rawName) ? rawName : simple;
  if (seen.has(key)) return false;
  seen.add(key);
  // 接口/别名声明的类型体使用模块根作用域解析 typeof，避免受调用点局部遮蔽影响。
  const typeScope = ctx.rootScope ?? scope;
  const iface = ctx.interfaces.get(key);
  if (iface) {
    for (const member of iface.members) {
      if (!ts.isPropertySignature(member) && !ts.isMethodSignature(member)) continue;
      if (memberPropertyName(member) !== propName) continue;
      if (ts.isPropertySignature(member) && isTranslateTypeNode(member.type, ctx, new Set(), typeScope)) return true;
    }
    for (const clause of iface.heritageClauses ?? []) {
      for (const heritage of clause.types) {
        const heritageName = entityNameText(heritage.expression);
        if (typeHasTranslatePropertyByName(heritageName, propName, ctx, seen, typeScope)) return true;
      }
    }
    return false;
  }
  const alias = ctx.typeAliases.get(key);
  if (alias) return typeHasTranslateProperty(alias, propName, ctx, seen, ctx.typeAliasScopes.get(key) ?? typeScope);
  return false;
}

function typeNodeFromBinding(binding) {
  if (!binding) return null;
  if (binding.kind === "param" || binding.kind === "var") return binding.typeNode ?? null;
  return null;
}

function resolvesToNamespace(name, scope, ctx, seen = new Set()) {
  if (!name || !scope || seen.has(name)) return false;
  seen.add(name);
  const binding = scope.lookup(name);
  if (!binding) return ctx.i18nNamespaces.has(name) || ctx.hookNamespaces.has(name);
  if (binding.kind === "namespace") return true;
  if (binding.kind === "var" && binding.init) {
    const init = unwrapExpression(binding.init);
    if (init && ts.isIdentifier(init)) return resolvesToNamespace(init.text, binding.scope, ctx, seen);
  }
  return false;
}

function sourceIdentifierHasTranslationProperty(propName, sourceName, scope, ctx) {
  const source = scope.lookup(sourceName);
  if (!source) return resolvesToNamespace(sourceName, scope, ctx) && propName === "t";
  if (source.kind === "namespace") return propName === "t";
  if (resolvesToNamespace(sourceName, scope, ctx)) return propName === "t";
  const sourceType = typeNodeFromBinding(source);
  if (sourceType) return typeHasTranslateProperty(sourceType, propName, ctx, new Set(), scope);
  return false;
}

function expressionIsTranslationValue(expr, scope, ctx, seen = new Set()) {
  const node = unwrapExpression(expr);
  if (!node || !scope) return false;
  if (ts.isIdentifier(node)) {
    const binding = scope.lookup(node.text);
    if (!binding) return false;
    return bindingIsTranslation(binding, ctx, seen);
  }
  if (ts.isCallExpression(node)) return isUseTExpression(node, scope, ctx);
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)) {
    const target = unwrapExpression(node.expression);
    if (!target || !ts.isIdentifier(target)) return false;
    const binding = scope.lookup(target.text);
    if (!binding) return ctx.i18nNamespaces.has(target.text) && node.name.text === "t";
    if (binding.kind === "namespace") return node.name.text === "t";
    if (resolvesToNamespace(target.text, scope, ctx)) return node.name.text === "t";
    const typeNode = typeNodeFromBinding(binding) ?? (binding.kind === "destructured" ? binding.sourceTypeNode : null);
    if (typeNode) return typeHasTranslateProperty(typeNode, node.name.text, ctx, new Set(), binding.scope ?? scope);
    return false;
  }
  return false;
}

function expressionProvidesTranslationProperty(expr, propName, scope, ctx, seen) {
  const node = unwrapExpression(expr);
  if (!node || !scope) return false;
  if (ts.isIdentifier(node)) return sourceIdentifierHasTranslationProperty(propName, node.text, scope, ctx);
  if (ts.isObjectLiteralExpression(node)) {
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop)) {
        if (memberPropertyName(prop) !== propName) continue;
        return expressionIsTranslationValue(prop.initializer, scope, ctx, seen);
      }
      if (ts.isShorthandPropertyAssignment(prop)) {
        if (prop.name.text !== propName) continue;
        return expressionIsTranslationValue(prop.name, scope, ctx, seen);
      }
    }
    return false;
  }
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name) && node.name.text === propName) {
    return expressionIsTranslationValue(node, scope, ctx, seen);
  }
  return false;
}

function bindingIsTranslation(binding, ctx, seen = new Set()) {
  if (!binding) return false;
  if (seen.has(binding)) return false;
  seen.add(binding);
  switch (binding.kind) {
    case "translation":
      return true;
    case "hook":
    case "namespace":
    case "other":
    case "func":
      return false;
    case "param":
      if (binding.propagated) return true;
      if (isTranslateTypeNode(binding.typeNode, ctx, new Set(), binding.scope ?? null)) return true;
      if (binding.initializer) return expressionIsTranslationValue(binding.initializer, binding.scope ?? null, ctx, seen);
      return false;
    case "destructured": {
      const scope = binding.scope ?? null;
      if (!scope) return false;
      if (binding.sourceTypeNode) {
        return typeHasTranslateProperty(binding.sourceTypeNode, binding.propName, ctx, new Set(), scope);
      }
      if (binding.sourceIdentifier) {
        return sourceIdentifierHasTranslationProperty(binding.propName, binding.sourceIdentifier, scope, ctx);
      }
      if (binding.sourceExpression) {
        return expressionProvidesTranslationProperty(binding.sourceExpression, binding.propName, scope, ctx, seen);
      }
      return false;
    }
    case "var": {
      if (!binding.init) return false;
      if (isUseTExpression(binding.init, binding.scope, ctx)) return true;
      const init = unwrapExpression(binding.init);
      if (init && ts.isIdentifier(init)) {
        const target = binding.scope.lookup(init.text);
        return bindingIsTranslation(target, ctx, seen);
      }
      return false;
    }
    default:
      return false;
  }
}

function isTranslationIdentifier(name, scope, ctx) {
  const binding = scope.lookup(name);
  if (!binding) return name === "t" || name === "tr";
  return bindingIsTranslation(binding, ctx);
}

function calleeIsTranslation(calleeNode, scope, ctx) {
  const callee = unwrapExpression(calleeNode);
  if (!callee) return false;
  if (ts.isIdentifier(callee)) return isTranslationIdentifier(callee.text, scope, ctx);
  if (ts.isCallExpression(callee)) return isUseTExpression(callee, scope, ctx);
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name)) {
    const expr = unwrapExpression(callee.expression);
    if (!expr || !ts.isIdentifier(expr)) return false;
    const binding = scope.lookup(expr.text);
    if (!binding) return ctx.i18nNamespaces.has(expr.text) && callee.name.text === "t";
    if (binding.kind === "namespace") return callee.name.text === "t";
    const typeNode = typeNodeFromBinding(binding) ?? (binding.kind === "destructured" ? binding.sourceTypeNode : null);
    if (typeNode) return typeHasTranslateProperty(typeNode, callee.name.text, ctx, new Set(), binding.scope ?? scope);
    return false;
  }
  return false;
}

function extractStaticKey(arg) {
  if (!arg) return null;
  const node = unwrapExpression(arg);
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

function analyzeFile(file) {
  const content = fs.readFileSync(file, "utf8");
  const scriptKind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, scriptKind);
  const ctx = {
    file,
    sf,
    rootScope: null,
    useTNames: new Set(),
    hookNamespaces: new Set(),
    i18nNamespaces: new Set(),
    translateTypeNames: new Set(),
    translateValueNames: new Set(),
    typeAliases: new Map(),
    typeAliasScopes: new Map(),
    interfaces: new Map(),
  };
  const root = new Scope(null);
  ctx.rootScope = root;

  for (const statement of sf.statements) {
    if (ts.isImportDeclaration(statement)) {
      const specifier = ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : "";
      const fromI18n = isI18nModule(specifier, path.dirname(file));
      const clause = statement.importClause;
      if (!clause) continue;
      if (clause.name) root.declare(clause.name.text, { kind: "other" });
      const named = clause.namedBindings;
      if (!named) continue;
      if (ts.isNamespaceImport(named)) {
        const local = named.name.text;
        if (fromI18n && !clause.isTypeOnly) {
          ctx.hookNamespaces.add(local);
          ctx.i18nNamespaces.add(local);
          root.declare(local, { kind: "namespace" });
        } else {
          root.declare(local, { kind: "other" });
        }
        continue;
      }
      if (ts.isNamedImports(named)) {
        for (const element of named.elements) {
          const imported = (element.propertyName ?? element.name).text;
          const local = element.name.text;
          const typeOnly = clause.isTypeOnly || element.isTypeOnly;
          if (fromI18n) {
            if (imported === "Translate") ctx.translateTypeNames.add(local);
            if (!typeOnly && imported === "useT") {
              ctx.useTNames.add(local);
              root.declare(local, { kind: "hook" });
              continue;
            }
            if (!typeOnly && imported === "t") {
              ctx.translateValueNames.add(local);
              root.declare(local, { kind: "translation" });
              continue;
            }
          }
          if (!typeOnly) root.declare(local, { kind: "other" });
        }
      }
      continue;
    }
    if (ts.isTypeAliasDeclaration(statement)) {
      ctx.typeAliases.set(statement.name.text, statement.type);
      ctx.typeAliasScopes.set(statement.name.text, root);
    } else if (ts.isInterfaceDeclaration(statement)) ctx.interfaces.set(statement.name.text, statement);
  }

  function declareNestedPattern(name, scope) {
    if (!name) return;
    if (!ts.isObjectBindingPattern(name) && !ts.isArrayBindingPattern(name)) return;
    for (const element of name.elements) {
      if (!ts.isBindingElement(element)) continue;
      if (ts.isIdentifier(element.name)) scope.declare(element.name.text, { kind: "other" });
      else declareNestedPattern(element.name, scope);
    }
  }

  function declareParameters(parameters, scope) {
    const byIndex = [];
    parameters.forEach((param, index) => {
      if (ts.isIdentifier(param.name)) {
        const binding = {
          kind: "param",
          typeNode: param.type ?? null,
          initializer: param.initializer ?? null,
          name: param.name.text,
          scope,
          paramIndex: index,
          propagated: false,
        };
        scope.declare(param.name.text, binding);
        byIndex[index] = binding;
      } else if (ts.isObjectBindingPattern(param.name)) {
        for (const element of param.name.elements) {
          if (!element.name) continue;
          if (!ts.isIdentifier(element.name)) {
            declareNestedPattern(element.name, scope);
            continue;
          }
          const propName = element.propertyName && (ts.isIdentifier(element.propertyName) || ts.isStringLiteral(element.propertyName))
            ? element.propertyName.text
            : element.name.text;
          scope.declare(element.name.text, {
            kind: "destructured",
            propName,
            sourceTypeNode: param.type ?? null,
            sourceIdentifier: null,
            sourceExpression: param.initializer ?? null,
            scope,
          });
        }
        byIndex[index] = null;
      } else if (ts.isArrayBindingPattern(param.name)) {
        for (const element of param.name.elements) {
          if (ts.isBindingElement(element) && ts.isIdentifier(element.name)) scope.declare(element.name.text, { kind: "other" });
          else if (ts.isBindingElement(element)) declareNestedPattern(element.name, scope);
        }
        byIndex[index] = null;
      }
    });
    return byIndex;
  }

  function declareVariableDeclaration(decl, scope) {
    if (ts.isIdentifier(decl.name)) {
      scope.declare(decl.name.text, {
        kind: "var",
        name: decl.name.text,
        init: decl.initializer ?? null,
        typeNode: decl.type ?? null,
        scope,
      });
      return;
    }
    if (ts.isObjectBindingPattern(decl.name)) {
      let sourceIdentifier = null;
      const init = decl.initializer ? unwrapExpression(decl.initializer) : null;
      if (init && ts.isIdentifier(init)) sourceIdentifier = init.text;
      for (const element of decl.name.elements) {
        if (!element.name) continue;
        if (!ts.isIdentifier(element.name)) {
          declareNestedPattern(element.name, scope);
          continue;
        }
        const propName = element.propertyName && (ts.isIdentifier(element.propertyName) || ts.isStringLiteral(element.propertyName))
          ? element.propertyName.text
          : element.name.text;
        scope.declare(element.name.text, {
          kind: "destructured",
          propName,
          sourceTypeNode: decl.type ?? null,
          sourceIdentifier: decl.type ? null : sourceIdentifier,
          sourceExpression: decl.initializer ?? null,
          scope,
        });
      }
      return;
    }
    if (ts.isArrayBindingPattern(decl.name)) {
      for (const element of decl.name.elements) {
        if (ts.isBindingElement(element) && ts.isIdentifier(element.name)) scope.declare(element.name.text, { kind: "other" });
        else if (ts.isBindingElement(element)) declareNestedPattern(element.name, scope);
      }
    }
  }

  function predeclareStatements(statements, scope) {
    for (const statement of statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name) {
        scope.declare(statement.name.text, { kind: "func", node: statement, name: statement.name.text });
      } else if (ts.isClassDeclaration(statement) && statement.name) {
        scope.declare(statement.name.text, { kind: "other" });
      } else if (ts.isEnumDeclaration(statement)) {
        scope.declare(statement.name.text, { kind: "other" });
      } else if (ts.isVariableStatement(statement)) {
        for (const decl of statement.declarationList.declarations) declareVariableDeclaration(decl, scope);
      }
    }
  }

  predeclareStatements(sf.statements, root);

  const callSites = [];
  const functionRecords = new Map();

  function visitBindingDefaults(name, scope) {
    if (!name) return;
    if (!ts.isObjectBindingPattern(name) && !ts.isArrayBindingPattern(name)) return;
    for (const element of name.elements) {
      if (!ts.isBindingElement(element)) continue;
      if (element.initializer) visit(element.initializer, scope);
      visitBindingDefaults(element.name, scope);
    }
  }

  function visitBlock(block, outerScope) {
    const blockScope = new Scope(outerScope);
    predeclareStatements(block.statements, blockScope);
    for (const statement of block.statements) visit(statement, blockScope);
  }

  function visitFunctionLike(node, outerScope) {
    const fnScope = new Scope(outerScope);
    if (ts.isFunctionExpression(node) && node.name) fnScope.declare(node.name.text, { kind: "other" });
    const parameters = node.parameters ?? [];
    const paramBindings = declareParameters(parameters, fnScope);
    functionRecords.set(node, { paramBindings, scope: fnScope });
    // 参数默认值属于参数作用域：必须先于函数体访问，且不引入函数体内部声明。
    for (const param of parameters) {
      if (param.initializer) visit(param.initializer, fnScope);
      visitBindingDefaults(param.name, fnScope);
    }
    const body = node.body;
    if (!body) return;
    if (ts.isBlock(body)) visitBlock(body, fnScope);
    else visit(body, fnScope);
  }

  function visitForLoop(node, scope) {
    const loopScope = new Scope(scope);
    if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      if (node.initializer && ts.isVariableDeclarationList(node.initializer)) {
        for (const decl of node.initializer.declarations) {
          declareVariableDeclaration(decl, loopScope);
          if (decl.initializer) visit(decl.initializer, loopScope);
          visitBindingDefaults(decl.name, loopScope);
        }
      } else if (node.initializer) {
        visit(node.initializer, loopScope);
      }
      if (node.expression) visit(node.expression, loopScope);
      visit(node.statement, loopScope);
      return;
    }
    if (node.initializer && ts.isVariableDeclarationList(node.initializer)) {
      for (const decl of node.initializer.declarations) {
        declareVariableDeclaration(decl, loopScope);
        if (decl.initializer) visit(decl.initializer, loopScope);
        visitBindingDefaults(decl.name, loopScope);
      }
    } else if (node.initializer) {
      visit(node.initializer, loopScope);
    }
    if (node.condition) visit(node.condition, loopScope);
    if (node.incrementor) visit(node.incrementor, loopScope);
    visit(node.statement, loopScope);
  }

  function visit(node, scope) {
    if (!node) return;
    if (ts.isImportDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    if (ts.isCallExpression(node)) {
      callSites.push({ node, scope });
      ts.forEachChild(node, (child) => visit(child, scope));
      return;
    }
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) {
      visitFunctionLike(node, scope);
      return;
    }
    if (ts.isBlock(node)) {
      visitBlock(node, scope);
      return;
    }
    if (ts.isSwitchStatement(node)) {
      // switch 的全部 case 共享同一个块级作用域，局部 function/let/const 声明必须预先登记以正确遮蔽。
      const switchScope = new Scope(scope);
      const statements = [];
      for (const clause of node.caseBlock.clauses) {
        for (const statement of clause.statements) statements.push(statement);
      }
      predeclareStatements(statements, switchScope);
      visit(node.expression, scope);
      for (const clause of node.caseBlock.clauses) {
        if (ts.isCaseClause(clause) && clause.expression) visit(clause.expression, switchScope);
        for (const statement of clause.statements) visit(statement, switchScope);
      }
      return;
    }
    if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      visitForLoop(node, scope);
      return;
    }
    if (ts.isCatchClause(node)) {
      const catchScope = new Scope(scope);
      const variable = node.variableDeclaration;
      if (variable && ts.isIdentifier(variable.name)) catchScope.declare(variable.name.text, { kind: "other" });
      visitBlock(node.block, catchScope);
      return;
    }
    if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (decl.initializer) visit(decl.initializer, scope);
        visitBindingDefaults(decl.name, scope);
      }
      return;
    }
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      const classScope = new Scope(scope);
      if (node.name) classScope.declare(node.name.text, { kind: "other" });
      for (const member of node.members) visit(member, classScope);
      return;
    }
    ts.forEachChild(node, (child) => visit(child, scope));
  }

  visit(sf, root);

  /* 第二阶段：按真实调用点传播翻译参数身份（固定点） */
  function resolveCallTarget(node, scope) {
    const callee = unwrapExpression(node.expression);
    if (!callee || !ts.isIdentifier(callee)) return null;
    let binding = scope.lookup(callee.text);
    const seen = new Set();
    while (binding && !seen.has(binding)) {
      seen.add(binding);
      if (binding.kind === "func") return binding.node;
      if (binding.kind === "var" && binding.init) {
        const init = unwrapExpression(binding.init);
        if (!init) return null;
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init;
        if (ts.isIdentifier(init)) {
          binding = binding.scope.lookup(init.text);
          continue;
        }
      }
      return null;
    }
    return null;
  }

  function callableArgIsTranslation(arg, scope) {
    return expressionIsTranslationValue(arg, scope, ctx, new Set());
  }

  function typeMayAcceptTranslation(typeNode, scope, seen = new Set()) {
    if (!typeNode) return true;
    if (ts.isParenthesizedTypeNode(typeNode)) return typeMayAcceptTranslation(typeNode.type, scope, seen);
    if (ts.isUnionTypeNode(typeNode) || ts.isIntersectionTypeNode(typeNode)) {
      return typeNode.types.some((member) => typeMayAcceptTranslation(member, scope, seen));
    }
    if (ts.isFunctionTypeNode(typeNode) || ts.isConstructorTypeNode(typeNode)) return true;
    if (ts.isTypeLiteralNode(typeNode)) {
      return typeNode.members.some((member) => ts.isCallSignatureDeclaration(member) || ts.isConstructSignatureDeclaration(member));
    }
    if (ts.isTypeQueryNode(typeNode)) return isTranslateTypeNode(typeNode, ctx, new Set(), scope);
    if (ts.isTypeReferenceNode(typeNode)) {
      const name = entityNameText(typeNode.typeName);
      if (name === "Function" || ctx.translateTypeNames.has(name)) return true;
      if (!seen.has(name)) {
        seen.add(name);
        const alias = ctx.typeAliases.get(name);
        if (alias) return typeMayAcceptTranslation(alias, ctx.typeAliasScopes.get(name) ?? scope, seen);
      }
    }
    return false;
  }

  function paramMayAcceptTranslation(binding) {
    if (!binding || !binding.typeNode) return true;
    return typeMayAcceptTranslation(binding.typeNode, binding.scope ?? null, new Set());
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const site of callSites) {
      const target = resolveCallTarget(site.node, site.scope);
      if (!target) continue;
      const record = functionRecords.get(target);
      if (!record) continue;
      const args = site.node.arguments ?? [];
      for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        if (!arg || ts.isSpreadElement(arg)) continue;
        const paramBinding = record.paramBindings[index];
        if (!paramBinding || Array.isArray(paramBinding)) continue;
        if (paramBinding.propagated) continue;
        if (!paramMayAcceptTranslation(paramBinding)) continue;
        if (!callableArgIsTranslation(arg, site.scope)) continue;
        paramBinding.propagated = true;
        changed = true;
      }
    }
  }

  /* 第三阶段：在最终绑定身份下提取翻译调用与静态键 */
  const usages = [];
  for (const site of callSites) {
    const node = site.node;
    if (!calleeIsTranslation(node.expression, site.scope, ctx)) continue;
    const key = extractStaticKey(node.arguments[0]);
    if (!key || !CJK_RANGE.test(key)) continue;
    usages.push({ key, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
  }
  return usages;
}

const usages = new Map();
for (const file of sourceFiles) {
  if (file.includes(`${path.sep}i18n${path.sep}`)) continue;
  const relative = path.relative(projectRoot, file);
  const counted = new Set();
  for (const { key, line } of analyzeFile(file)) {
    const location = `${relative}:${line}`;
    const locations = usages.get(key) ?? [];
    if (!locations.includes(location)) locations.push(location);
    if (!counted.has(location)) counted.add(location);
    usages.set(key, locations);
  }
}

/* 3. 统计缺失与未用 */
const missingEntries = [...usages].filter(([key]) => !dictionaryKeys.has(key));
const unusedKeys = [...dictionaryKeys].filter(([key]) => !usages.has(key));
const unusedGrouped = new Map();
for (const [key, fileName] of unusedKeys) {
  const group = unusedGrouped.get(fileName) ?? [];
  group.push(key);
  unusedGrouped.set(fileName, group);
}
const unusedByFile = Object.fromEntries(
  [...unusedGrouped.entries()].sort(([a], [b]) => a.localeCompare(b)),
);

if (wantJson) {
  const output = {
    dictKeys: dictionaryKeys.size,
    usedKeys: usages.size,
    unusedCount: unusedKeys.length,
    missing: missingEntries.map(([key, locations]) => ({ key, locations })),
    duplicates: duplicateKeys,
    unusedByFile,
  };
  if (wantLocations) {
    output.used = Object.fromEntries(
      [...usages].map(([key, locations]) => [key, locations.map((location) => normalizePath(location))]),
    );
  }
  console.log(JSON.stringify(output, null, 2));
} else {
  console.log(`dict keys: ${dictionaryKeys.size}, used CJK keys: ${usages.size}, unused: ${unusedKeys.length}, missing: ${missingEntries.length}`);
  for (const [key, locations] of missingEntries) {
    console.log(`MISSING ${JSON.stringify(key)}  <- ${locations.slice(0, 3).join(", ")}`);
  }
  if (duplicateKeys.length > 0) {
    console.error(`duplicate dictionary keys: ${duplicateKeys.length}`);
    for (const duplicate of duplicateKeys) console.error(`DUPLICATE ${duplicate}`);
  }
  if (wantUnusedList) {
    console.log("Note: dynamically constructed keys (e.g. server ApiError strings or config labels) may appear as statically unused.");
    for (const [fileName, list] of [...unusedGrouped.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      console.log(`UNUSED [${fileName}] (${list.length})`);
      for (const key of list) console.log(`  - ${JSON.stringify(key)}`);
    }
  }
}

if (missingEntries.length > 0 || duplicateKeys.length > 0) process.exit(1);
