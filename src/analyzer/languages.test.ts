import { describe, expect, it } from 'vitest';
import {
  analyzeSampleRepo,
  buildAnalysisReport,
  buildDependencyGraph,
  computeImpactAnalysis,
  detectLanguage,
  isBarrelFile,
  isNamedEntryPoint,
  isTestFile,
  parseSourceFile,
  resolveImportSpecifier,
  type RepoInfo,
  type SourceFile,
} from './index';

function makeFile(
  path: string,
  content: string,
  language: SourceFile['language']
): SourceFile {
  return {
    path,
    content,
    language,
    sizeBytes: content.length,
  };
}

function makeRepo(name: string, language: string): RepoInfo {
  return {
    owner: 'acme',
    name,
    fullName: `acme/${name}`,
    description: null,
    defaultBranch: 'main',
    analyzedBranch: 'main',
    url: `https://github.com/acme/${name}`,
    isSample: false,
    sourceKind: 'local-folder',
    stars: null,
    language,
    sizeKb: 10,
    updatedAt: null,
  };
}

describe('Go (.go) support', () => {
  it('parses single and grouped imports, comments, raw strings, structs, and complexity', () => {
    expect(detectLanguage('cmd/server/main.go')).toBe('go');
    const code = `package main

import "fmt"
import (
	alias "net/http"
	_ "github.com/lib/pq"
	. "github.com/acme/app/pkg/math"
	"github.com/acme/app/internal/orders"
)

// import "commented/out"
/*
import "block/commented"
*/
const rawSnippet = \`
import "inside/backtick/string"
if x > 0 { for i := 0; i < 2; i++ {} }
\`

type Server struct {
	Port int
}

func run(x int, ok bool) int {
	if x > 0 && ok {
		for i := 0; i < x; i++ {
			switch i {
			case 1:
				return 1
			default:
				if i == 2 || i == 3 {
					continue
				}
			}
		}
	}
	return 0
}
`;
    const parsed = parseSourceFile('cmd/server/main.go', code, 'go');
    const specs = parsed.imports.map((i) => i.specifier);

    expect(specs).toEqual([
      'net/http',
      'github.com/lib/pq',
      'github.com/acme/app/pkg/math',
      'github.com/acme/app/internal/orders',
      'fmt',
    ]);
    expect(specs).not.toContain('commented/out');
    expect(specs).not.toContain('block/commented');
    expect(specs).not.toContain('inside/backtick/string');
    expect(parsed.packageName).toBe('main');
    expect(parsed.hasEntrySignature).toBe(true);
    expect(parsed.functions).toBe(1);
    expect(parsed.classes).toBe(1);
    // 2x if + 1x for + 1x case + 1x default + && + || = 7
    expect(parsed.complexity).toBe(7);
    expect(parsed.parseNote).toBeNull();
  });

  it('resolves go.mod internal packages, detects stdlib vs third-party, cycles, dead code, and entry points', () => {
    const goMod = `module github.com/acme/shop\n\ngo 1.22\n`;
    const files: SourceFile[] = [
      makeFile(
        'cmd/api/main.go',
        `package main
import (
	"fmt"
	"github.com/gin-gonic/gin"
	"github.com/acme/shop/internal/orders"
)
func main() {
	_ = gin.Version
	fmt.Println(orders.Place())
}
`,
        'go'
      ),
      makeFile(
        'internal/orders/orders.go',
        `package orders
import "github.com/acme/shop/internal/payments"
func Place() bool { return payments.Check() }
func Ping() bool { return true }
`,
        'go'
      ),
      makeFile(
        'internal/payments/payments.go',
        `package payments
import "github.com/acme/shop/internal/orders"
func Check() bool { return orders.Ping() }
`,
        'go'
      ),
      makeFile(
        'internal/legacy/dead.go',
        `package legacy
import "strings"
func UnusedHelper(s string) string {
	if s == "" { return "" }
	return strings.TrimSpace(s)
}
`,
        'go'
      ),
      makeFile(
        'internal/orders/orders_test.go',
        `package orders
import "testing"
func TestPlace(t *testing.T) {}
`,
        'go'
      ),
    ];

    const aux = new Map([['go.mod', goMod]]);
    const fileSet = new Set(files.map((f) => f.path));

    // Resolve single internal import via go.mod directly
    const resolved = resolveImportSpecifier(
      'cmd/api/main.go',
      'github.com/acme/shop/internal/orders',
      fileSet,
      'go',
      { auxiliaryFiles: aux, kind: 'go-import' }
    );
    expect(resolved.resolved).toBe('internal/orders/orders.go');
    expect(resolved.isExternal).toBe(false);

    // Stdlib vs third-party
    const stdResolved = resolveImportSpecifier('cmd/api/main.go', 'net/http', fileSet, 'go', {
      auxiliaryFiles: aux,
    });
    expect(stdResolved.resolved).toBeNull();
    expect(stdResolved.isExternal).toBe(true);

    const tpResolved = resolveImportSpecifier(
      'cmd/api/main.go',
      'github.com/gin-gonic/gin/binding',
      fileSet,
      'go',
      { auxiliaryFiles: aux }
    );
    expect(tpResolved.resolved).toBeNull();
    expect(tpResolved.isExternal).toBe(true);

    const report = buildAnalysisReport({
      repo: makeRepo('shop-go', 'Go'),
      files,
      totalTreeFiles: 6,
      skipped: [{ path: 'go.mod', reason: 'Used for dependency audit only' }],
      notices: [],
      isPartial: false,
      auxiliaryFiles: aux,
    });

    expect(report.summary.languages.go).toBe(5);
    expect(report.summary.cycleCount).toBe(1);
    expect(report.cycles[0]?.files.sort()).toEqual([
      'internal/orders/orders.go',
      'internal/payments/payments.go',
    ]);
    expect(report.entryPoints).toContain('cmd/api/main.go');
    expect(report.deadCodeCandidates.map((d) => d.path)).toContain('internal/legacy/dead.go');
    expect(report.deadCodeCandidates.map((d) => d.path)).not.toContain('cmd/api/main.go');
    expect(report.deadCodeCandidates.map((d) => d.path)).not.toContain(
      'internal/orders/orders_test.go'
    );
    expect(report.graph.externalPackages.map((p) => p.name)).toContain(
      'github.com/gin-gonic/gin'
    );
    expect(report.graph.builtinModules.map((m) => m.name)).toContain('fmt');
    expect(report.graph.builtinModules.map((m) => m.name)).toContain('strings');
    expect(isTestFile('internal/orders/orders_test.go')).toBe(true);
    expect(isNamedEntryPoint('cmd/worker/main.go', true)).toBe(true);
  });

  it('handles malformed Go and binary content without throwing and validates sample/sample-go', () => {
    const broken = parseSourceFile('broken.go', 'package main\nfunc broken( { { { {', 'go');
    expect(broken.parseNote).toContain('Unbalanced braces');

    const binary = parseSourceFile('bin.go', 'package main\0bin', 'go');
    expect(binary.imports).toEqual([]);
    expect(binary.parseNote).toContain('binary');

    const sample = analyzeSampleRepo('sample/sample-go');
    expect(sample.summary.languages.go).toBe(6);
    expect(sample.summary.cycleCount).toBe(1);
    expect(sample.summary.deadCodeCandidateCount).toBeGreaterThanOrEqual(1);
    expect(sample.deadCodeCandidates.map((d) => d.path)).toContain('internal/legacy/coupon.go');
    expect(sample.entryPoints).toContain('cmd/api/main.go');
  });
});

describe('Java (.java) support', () => {
  it('parses package, static/wildcard imports, text blocks, methods, classes, and complexity without generics noise', () => {
    expect(detectLanguage('src/main/java/com/acme/App.java')).toBe('java');
    const code = `package com.acme.app;

import java.util.List;
import static java.util.Collections.emptyList;
import com.acme.app.service.*;
import org.springframework.boot.autoconfigure.SpringBootApplication;

// import com.fake.CommentedOut;
/* import com.fake.BlockCommented; */

@SpringBootApplication
public class App {
  private static final String SQL = """
      import com.fake.InTextBlock;
      if (a && b) ? c : d
      """;

  public static void main(String[] args) {
    List<?> wild = emptyList();
    if (wild.isEmpty() || args.length > 0) {
      int x = args.length > 1 ? 10 : 20;
      for (int i = 0; i < x; i++) {
        System.out.println(i);
      }
    }
  }
}
`;
    const parsed = parseSourceFile('src/main/java/com/acme/App.java', code, 'java');
    const specs = parsed.imports.map((i) => i.specifier);

    expect(specs).toEqual([
      'java.util.List',
      'java.util.Collections.emptyList',
      'com.acme.app.service.*',
      'org.springframework.boot.autoconfigure.SpringBootApplication',
    ]);
    expect(specs).not.toContain('com.fake.CommentedOut');
    expect(specs).not.toContain('com.fake.BlockCommented');
    expect(specs).not.toContain('com.fake.InTextBlock');
    expect(parsed.packageName).toBe('com.acme.app');
    expect(parsed.hasEntrySignature).toBe(true);
    expect(parsed.classes).toBe(1);
    expect(parsed.functions).toBe(1);
    // 1x if + || + 1x ternary (List<?> ignored!) + 1x for = 4
    expect(parsed.complexity).toBe(4);
    expect(parsed.parseNote).toBeNull();
  });

  it('resolves Maven and plain package layouts, distinguishes test files carefully, and finds cycles/dead code', () => {
    expect(isTestFile('src/test/java/com/acme/AppTest.java')).toBe(true);
    expect(isTestFile('com/acme/AppIT.java')).toBe(true);
    expect(isTestFile('com/acme/OrderTests.java')).toBe(true);
    // Regression check: Audit.java / Init.java must NOT match *IT.java
    expect(isTestFile('com/acme/Audit.java')).toBe(false);
    expect(isTestFile('com/acme/Init.java')).toBe(false);

    const files: SourceFile[] = [
      // Plain non-Maven layout relying on `package` declaration
      makeFile(
        'com/acme/plain/Main.java',
        `package com.acme.plain;
import com.acme.plain.billing.*;
import static com.acme.plain.Audit.logEvent;
public class Main {
  public static void main(String[] args) {
    logEvent("start");
    new OrderSvc().run();
  }
}
`,
        'java'
      ),
      makeFile(
        'com/acme/plain/Audit.java',
        `package com.acme.plain;
import java.time.Instant;
public class Audit {
  public static void logEvent(String msg) { Instant.now(); }
}
`,
        'java'
      ),
      makeFile(
        'com/acme/plain/billing/OrderSvc.java',
        `package com.acme.plain.billing;
import com.acme.plain.billing.PaySvc;
public class OrderSvc {
  public void run() { new PaySvc().charge(); }
}
`,
        'java'
      ),
      makeFile(
        'com/acme/plain/billing/PaySvc.java',
        `package com.acme.plain.billing;
import com.acme.plain.billing.OrderSvc;
public class PaySvc {
  public void charge() { new OrderSvc(); }
}
`,
        'java'
      ),
      makeFile(
        'com/acme/plain/legacy/LegacyUtil.java',
        `package com.acme.plain.legacy;
public class LegacyUtil {
  public int calc(int v) { return v > 0 ? v : 0; }
}
`,
        'java'
      ),
    ];

    const report = buildAnalysisReport({
      repo: makeRepo('plain-java', 'Java'),
      files,
      totalTreeFiles: files.length,
      skipped: [],
      notices: [],
      isPartial: false,
    });

    expect(report.summary.languages.java).toBe(5);
    expect(report.entryPoints).toContain('com/acme/plain/Main.java');
    expect(report.summary.cycleCount).toBe(1);
    expect(report.cycles[0]?.files.sort()).toEqual([
      'com/acme/plain/billing/OrderSvc.java',
      'com/acme/plain/billing/PaySvc.java',
    ]);
    // Audit.java imported via `import static com.acme.plain.Audit.logEvent;` so NOT dead!
    expect(report.deadCodeCandidates.map((d) => d.path)).toEqual([
      'com/acme/plain/legacy/LegacyUtil.java',
    ]);
    expect(report.graph.builtinModules.map((m) => m.name)).toContain('java.time');
  });

  it('handles malformed Java/binary safely and validates sample/sample-java', () => {
    const broken = parseSourceFile('Broken.java', 'class Broken { { { { {', 'java');
    expect(broken.parseNote).toContain('Unbalanced braces');

    const binary = parseSourceFile('Bin.java', 'class A {}\0', 'java');
    expect(binary.imports).toEqual([]);
    expect(binary.parseNote).toContain('binary');

    const sample = analyzeSampleRepo('sample/sample-java');
    expect(sample.summary.languages.java).toBe(7);
    expect(sample.summary.cycleCount).toBe(1);
    expect(sample.entryPoints).toContain('src/main/java/com/sample/shop/Application.java');
    expect(sample.deadCodeCandidates.map((d) => d.path)).toContain(
      'src/main/java/com/sample/shop/legacy/LegacyDiscount.java'
    );
  });
});

describe('Rust (.rs) support', () => {
  it('parses use trees, pub use re-exports, external mod vs inline mod, lifetimes, raw strings, and complexity', () => {
    expect(detectLanguage('src/lib.rs')).toBe('rust');
    const code = `/* outer /* nested comment
use fake::nested;
*/ still inside outer */
// use fake::line;

mod auth;
pub mod routes;
mod inline_tests {
    fn helper() {}
}

use std::{collections::HashMap, io::{self, Read as IoRead}};
pub use crate::orders::{Order, compute as calc_order};
use super::shared::*;
extern crate serde_json;

const RAW: &str = r#"use fake::in_raw;"#;

pub struct Cache<'a> {
    name: &'a str,
}

pub async fn run(items: &[i32]) -> i32 {
    let mut total = 0;
    for item in items {
        if *item > 0 && *item < 10 || *item == 42 {
            match *item {
                1 => total += 1,
                _ => {
                    loop {
                        break;
                    }
                }
            }
        }
    }
    while total > 100 {
        total -= 1;
    }
    total
}
`;
    const parsed = parseSourceFile('src/service/mod.rs', code, 'rust');
    const specs = parsed.imports.map((i) => ({ spec: i.specifier, kind: i.kind }));

    expect(specs).toContainEqual({ spec: 'auth', kind: 'rust-mod' });
    expect(specs).toContainEqual({ spec: 'routes', kind: 'rust-mod' });
    expect(specs).not.toContainEqual({ spec: 'inline_tests', kind: 'rust-mod' });

    expect(specs).toContainEqual({ spec: 'std::collections::HashMap', kind: 'rust-use' });
    expect(specs).toContainEqual({ spec: 'std::io', kind: 'rust-use' });
    expect(specs).toContainEqual({ spec: 'std::io::Read', kind: 'rust-use' });
    expect(specs).toContainEqual({ spec: 'crate::orders::Order', kind: 're-export' });
    expect(specs).toContainEqual({ spec: 'crate::orders::compute', kind: 're-export' });
    expect(specs).toContainEqual({ spec: 'super::shared::*', kind: 'rust-use' });
    expect(specs).toContainEqual({ spec: 'serde_json', kind: 'rust-use' });

    const onlySpecs = parsed.imports.map((i) => i.specifier);
    expect(onlySpecs).not.toContain('fake::nested');
    expect(onlySpecs).not.toContain('fake::line');
    expect(onlySpecs).not.toContain('fake::in_raw');

    expect(parsed.classes).toBe(1);
    expect(parsed.functions).toBe(2); // inline_tests::helper + run
    // for + if + && + || + match + 2x => + loop + while = 9
    expect(parsed.complexity).toBe(9);
    expect(parsed.parseNote).toBeNull();
  });

  it('resolves mod.rs, super::, crate::, Cargo.toml hyphenated crates, stdlib, cycles, and dead code', () => {
    const cargoToml = `[package]
name = "billing-core"
version = "0.2.0"

[dependencies]
serde-json = "1.0"
`;
    const files: SourceFile[] = [
      makeFile(
        'src/lib.rs',
        `pub mod domain;
mod dead_mod;
pub use crate::domain::authorize;
`,
        'rust'
      ),
      makeFile(
        'src/domain/mod.rs',
        `pub mod orders;
pub mod payments;
pub use self::orders::place;

pub fn authorize() -> bool { true }
`,
        'rust'
      ),
      makeFile(
        'src/domain/orders.rs',
        `use serde_json::Value;
use super::payments::settle;
pub fn place(v: &Value) -> bool { settle(v.is_object()) }
pub fn valid() -> bool { true }
`,
        'rust'
      ),
      makeFile(
        'src/domain/payments.rs',
        `use std::sync::Arc;
use crate::domain::orders::valid;
pub fn settle(ok: bool) -> bool {
    let _ = Arc::new(ok);
    ok && valid()
}
`,
        'rust'
      ),
      makeFile(
        'src/orphan.rs',
        `pub fn nobody_calls_me(x: i32) -> i32 { if x > 0 { x } else { 0 } }
`,
        'rust'
      ),
      makeFile(
        'tests/integration_test.rs',
        `use billing_core::authorize;
#[test]
fn it_works() { assert!(authorize()); }
`,
        'rust'
      ),
    ];

    const aux = new Map([['Cargo.toml', cargoToml]]);
    const report = buildAnalysisReport({
      repo: makeRepo('billing-core', 'Rust'),
      files,
      totalTreeFiles: 7,
      skipped: [{ path: 'Cargo.toml', reason: 'Used for dependency audit only' }],
      notices: [],
      isPartial: false,
      auxiliaryFiles: aux,
    });

    expect(report.summary.languages.rust).toBe(6);
    expect(report.entryPoints).toContain('src/lib.rs');
    expect(report.deadCodeCandidates.map((d) => d.path)).toContain('src/orphan.rs');
    expect(report.deadCodeCandidates.map((d) => d.path)).not.toContain('src/lib.rs');
    expect(report.summary.cycleCount).toBe(1);
    expect(report.cycles[0]?.files.sort()).toEqual([
      'src/domain/orders.rs',
      'src/domain/payments.rs',
    ]);
    // Normalized serde_json -> serde-json from Cargo.toml
    expect(report.graph.externalPackages.map((p) => p.name)).toContain('serde-json');
    expect(report.graph.builtinModules.map((m) => m.name)).toContain('std');
    expect(isTestFile('tests/integration_test.rs')).toBe(true);
    expect(isTestFile('src/domain/orders_test.rs')).toBe(true);

    // Barrel check on src/domain/mod.rs (only re-exports? It has authorize fn so not pure barrel, check pure mod.rs)
    const pureMod = [
      makeFile(
        'src/api/mod.rs',
        `pub mod handlers;\npub use self::handlers::handle;\n`,
        'rust'
      ),
      makeFile('src/api/handlers.rs', `pub fn handle() {}\n`, 'rust'),
    ];
    const modGraph = buildDependencyGraph(pureMod);
    const modNode = modGraph.graph.nodes.find((n) => n.path === 'src/api/mod.rs')!;
    expect(isBarrelFile(modNode)).toBe(true);

    const impact = computeImpactAnalysis('src/domain/orders.rs', report.graph, report.riskScores);
    expect(impact.affectedCount).toBeGreaterThanOrEqual(2);
  });

  it('handles malformed Rust/binary safely and validates sample/sample-rust', () => {
    const broken = parseSourceFile('src/bad.rs', 'fn broken() { { { { {', 'rust');
    expect(broken.parseNote).toContain('Unbalanced braces');

    const binary = parseSourceFile('src/bin.rs', 'fn main() {}\0', 'rust');
    expect(binary.imports).toEqual([]);
    expect(binary.parseNote).toContain('binary');

    const sample = analyzeSampleRepo('sample/sample-rust');
    expect(sample.summary.languages.rust).toBe(6);
    expect(sample.summary.cycleCount).toBe(1);
    expect(sample.entryPoints).toContain('src/main.rs');
    expect(sample.deadCodeCandidates.map((d) => d.path)).toContain('src/legacy_promo.rs');
    expect(sample.graph.externalPackages.map((p) => p.name)).toContain('serde');
    expect(sample.graph.externalPackages.map((p) => p.name)).toContain('thiserror');
  });
});

describe('Package & module dead-code semantics (Go, Java, Rust)', () => {
  it('Go: treats root library package with zero internal imports (pflag-style) as 0 dead candidates', () => {
    const goMod = `module github.com/spf13/pflag\n\ngo 1.21\n`;
    const files: SourceFile[] = [
      makeFile('flag.go', `package pflag\ntype FlagSet struct{}\nfunc NewFlagSet() *FlagSet { return &FlagSet{} }\n`, 'go'),
      makeFile('bool.go', `package pflag\nfunc (f *FlagSet) Bool(name string) bool { return false }\n`, 'go'),
      makeFile('int_slice.go', `package pflag\nfunc (f *FlagSet) IntSlice(name string) []int { return nil }\n`, 'go'),
      makeFile('string.go', `package pflag\nfunc (f *FlagSet) String(name string) string { return "" }\n`, 'go'),
      makeFile('duration.go', `package pflag\nimport "time"\nfunc (f *FlagSet) Duration(name string) time.Duration { return 0 }\n`, 'go'),
    ];
    const report = buildAnalysisReport({
      repo: makeRepo('pflag', 'Go'),
      files,
      totalTreeFiles: 6,
      skipped: [{ path: 'go.mod', reason: 'Used for dependency audit only' }],
      notices: [],
      isPartial: false,
      auxiliaryFiles: new Map([['go.mod', goMod]]),
    });

    expect(report.summary.totalEdges).toBe(0);
    expect(report.deadCodeCandidates).toEqual([]);
  });

  it('Go: flags unreferenced internal packages as dead while keeping tested or cross-imported packages alive', () => {
    const goMod = `module github.com/acme/svc\n\ngo 1.22\n`;
    const files: SourceFile[] = [
      makeFile(
        'cmd/app/main.go',
        `package main\nimport "github.com/acme/svc/internal/used"\nfunc main() { used.Run() }\n`,
        'go'
      ),
      makeFile('internal/used/run.go', `package used\nfunc Run() {}\n`, 'go'),
      makeFile('internal/used/helpers.go', `package used\nfunc helper() {}\n`, 'go'),
      makeFile('internal/tested/store.go', `package tested\nfunc Save() {}\n`, 'go'),
      makeFile('internal/tested/store_test.go', `package tested_test\nfunc TestSave() {}\n`, 'go'),
      makeFile('internal/deadpkg/a.go', `package deadpkg\nfunc ExportedA() {}\n`, 'go'),
      makeFile('internal/deadpkg/b.go', `package deadpkg\nfunc helperB() {}\n`, 'go'),
    ];

    const report = buildAnalysisReport({
      repo: makeRepo('svc', 'Go'),
      files,
      totalTreeFiles: 8,
      skipped: [{ path: 'go.mod', reason: 'Used for dependency audit only' }],
      notices: [],
      isPartial: false,
      auxiliaryFiles: new Map([['go.mod', goMod]]),
    });

    expect(report.deadCodeCandidates.map((d) => d.path).sort()).toEqual([
      'internal/deadpkg/a.go',
      'internal/deadpkg/b.go',
    ]);
  });

  it('Java: protects public siblings and same-package references in live packages while still flagging unreachable code', () => {
    const files: SourceFile[] = [
      makeFile(
        'src/main/java/com/acme/live/Main.java',
        `package com.acme.live;
public class Main {
  public static void main(String[] args) {
    new PackageHelper().assist();
  }
}
`,
        'java'
      ),
      makeFile(
        'src/main/java/com/acme/live/PublicSibling.java',
        `package com.acme.live;
public class PublicSibling {
  public String id() { return "ok"; }
}
`,
        'java'
      ),
      makeFile(
        'src/main/java/com/acme/live/PackageHelper.java',
        `package com.acme.live;
class PackageHelper {
  void assist() {}
}
`,
        'java'
      ),
      makeFile(
        'src/main/java/com/acme/live/UnusedLocal.java',
        `package com.acme.live;
class UnusedLocal {
  void noop() {}
}
`,
        'java'
      ),
      makeFile(
        'src/main/java/com/acme/dead/OrphanService.java',
        `package com.acme.dead;
public class OrphanService {
  public void run() {}
}
`,
        'java'
      ),
    ];

    const report = buildAnalysisReport({
      repo: makeRepo('java-pkg', 'Java'),
      files,
      totalTreeFiles: files.length,
      skipped: [],
      notices: [],
      isPartial: false,
    });

    expect(report.deadCodeCandidates.map((d) => d.path).sort()).toEqual([
      'src/main/java/com/acme/dead/OrphanService.java',
      'src/main/java/com/acme/live/UnusedLocal.java',
    ]);
  });

  it('Rust: preserves modules declared via mod from lib.rs/main.rs and flags unreachable module subtrees as dead', () => {
    const cargoToml = `[package]\nname = "mod-demo"\nversion = "0.1.0"\n`;
    const files: SourceFile[] = [
      makeFile('src/lib.rs', `pub mod live_mod;\n`, 'rust'),
      makeFile('src/live_mod/mod.rs', `pub mod child;\n`, 'rust'),
      makeFile('src/live_mod/child.rs', `pub fn ok() -> bool { true }\n`, 'rust'),
      makeFile('src/dead_mod.rs', `mod nested;\npub fn dead() { nested::inner(); }\n`, 'rust'),
      makeFile('src/dead_mod/nested.rs', `pub fn inner() {}\n`, 'rust'),
    ];

    const report = buildAnalysisReport({
      repo: makeRepo('mod-demo', 'Rust'),
      files,
      totalTreeFiles: 6,
      skipped: [{ path: 'Cargo.toml', reason: 'Used for dependency audit only' }],
      notices: [],
      isPartial: false,
      auxiliaryFiles: new Map([['Cargo.toml', cargoToml]]),
    });

    expect(report.entryPoints).toContain('src/lib.rs');
    expect(report.deadCodeCandidates.map((d) => d.path).sort()).toEqual([
      'src/dead_mod.rs',
      'src/dead_mod/nested.rs',
    ]);
  });
});

