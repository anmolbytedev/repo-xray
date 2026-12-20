import type { RepoInfo, SourceFile } from './types';

export const SAMPLE_REPO_INFO: RepoInfo = {
  owner: 'sample',
  name: 'sample-shop',
  fullName: 'sample/sample-shop',
  description:
    'Built-in 9-file e-commerce TypeScript example containing one intentional circular import (orders <-> payments) and one dead-code candidate (src/legacy/promo.ts).',
  defaultBranch: 'main',
  analyzedBranch: 'main',
  url: 'https://github.com/sample/sample-shop',
  isSample: true,
  sourceKind: 'sample',
  stars: null,
  language: 'TypeScript',
  sizeKb: 12,
  updatedAt: null,
};

export const SAMPLE_PACKAGE_JSON = JSON.stringify(
  {
    name: 'sample-shop',
    version: '1.2.0',
    private: true,
    dependencies: {
      lodash: '^4.17.21',
    },
    devDependencies: {
      typescript: '^5.6.0',
      vitest: '^2.1.0',
    },
  },
  null,
  2
);

export const SAMPLE_PR_FIXTURE = {
  meta: {
    number: 42,
    title: 'feat(orders): refine VIP discount currency rounding in orders & currency',
    url: 'https://github.com/sample/sample-shop/pull/42',
    state: 'open' as const,
    author: 'alex-dev',
    baseBranch: 'main',
    headBranch: 'feat/vip-currency-rounding',
    headSha: 'sample42head',
    headRepoFullName: 'sample/sample-shop',
    changedFilesCount: 2,
    additions: 28,
    deletions: 9,
  },
  files: [
    {
      path: 'src/utils/currency.ts',
      status: 'modified' as const,
      additions: 16,
      deletions: 4,
    },
    {
      path: 'src/orders.ts',
      status: 'modified' as const,
      additions: 12,
      deletions: 5,
    },
  ],
};

function makeFile(path: string, content: string, language: SourceFile['language'] = 'typescript'): SourceFile {
  return {
    path,
    content,
    sizeBytes: new TextEncoder().encode(content).byteLength,
    language,
  };
}

export function getSampleShopFiles(): SourceFile[] {
  return [
    makeFile(
      'src/index.ts',
      `import { loadConfig } from './config';
import { getProduct, listProducts } from './catalog';
import { createOrder, getOrderSummary } from './orders';
import { formatMoney } from './utils/currency';

export function runCheckout(sku: string, quantity: number, userTier: 'std' | 'vip'): string {
  const config = loadConfig();
  const product = getProduct(sku);
  if (!product) {
    throw new Error(\`Unknown SKU: \${sku}\`);
  }
  const order = createOrder(product, quantity, userTier, config.taxRate);
  const summary = getOrderSummary(order.id);
  return \`Order \${summary.id}: \${formatMoney(summary.totalCents, config.currency)}\`;
}

export function listCatalogLabels(): string[] {
  const config = loadConfig();
  return listProducts().map((item) => \`\${item.name} (\${formatMoney(item.priceCents, config.currency)})\`);
}
`
    ),
    makeFile(
      'src/config.ts',
      `import type { ShopConfig } from './types';

const DEFAULT_CONFIG: ShopConfig = {
  currency: 'USD',
  taxRate: 0.0825,
  maxLineItems: 25,
  retryLimit: 3,
};

export function loadConfig(): ShopConfig {
  return { ...DEFAULT_CONFIG };
}
`
    ),
    makeFile(
      'src/types.ts',
      `export type CurrencyCode = 'USD' | 'EUR' | 'GBP';

export interface ShopConfig {
  currency: CurrencyCode;
  taxRate: number;
  maxLineItems: number;
  retryLimit: number;
}

export interface Product {
  sku: string;
  name: string;
  priceCents: number;
  stock: number;
  category: string;
}

export type OrderStatus = 'draft' | 'pending_payment' | 'paid' | 'failed';

export interface Order {
  id: string;
  sku: string;
  quantity: number;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  status: OrderStatus;
  paymentRef?: string;
}
`
    ),
    makeFile(
      'src/utils/currency.ts',
      `import type { CurrencyCode } from '../types';

const SYMBOLS: Record<CurrencyCode, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
};

export function formatMoney(cents: number, currency: CurrencyCode): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const major = Math.floor(abs / 100);
  const minor = String(abs % 100).padStart(2, '0');
  const symbol = SYMBOLS[currency] ?? '$';
  return negative ? \`-\${symbol}\${major}.\${minor}\` : \`\${symbol}\${major}.\${minor}\`;
}

export function applyPercent(cents: number, rate: number): number {
  if (rate <= 0 || cents <= 0) {
    return 0;
  }
  return Math.round(cents * rate);
}
`
    ),
    makeFile(
      'src/catalog.ts',
      `import type { Product } from './types';
import { formatMoney } from './utils/currency';

const INVENTORY: Product[] = [
  { sku: 'KB-65', name: 'Tactile 65% Keyboard', priceCents: 14900, stock: 12, category: 'hardware' },
  { sku: 'MS-WL', name: 'Precision Wireless Mouse', priceCents: 8900, stock: 34, category: 'hardware' },
  { sku: 'HUB-8', name: 'USB-C 8-Port Dock', priceCents: 6500, stock: 8, category: 'accessories' },
];

export function listProducts(category?: string): Product[] {
  if (!category) {
    return [...INVENTORY];
  }
  return INVENTORY.filter((item) => item.category === category);
}

export function getProduct(sku: string): Product | undefined {
  return INVENTORY.find((item) => item.sku === sku);
}

export function reserveStock(sku: string, quantity: number): boolean {
  const product = getProduct(sku);
  if (!product || quantity <= 0) {
    return false;
  }
  if (product.stock < quantity) {
    return false;
  }
  product.stock -= quantity;
  return true;
}

export function describeProduct(sku: string): string {
  const product = getProduct(sku);
  return product ? \`\${product.name} - \${formatMoney(product.priceCents, 'USD')}\` : 'Not found';
}
`
    ),
    makeFile(
      'src/orders.ts',
      `import type { Order, Product } from './types';
import { reserveStock } from './catalog';
import { applyPercent, formatMoney } from './utils/currency';
import { authorizePayment } from './payments';

const ORDER_STORE = new Map<string, Order>();
let sequence = 1000;

export function createOrder(
  product: Product,
  quantity: number,
  userTier: 'std' | 'vip',
  taxRate: number
): Order {
  if (quantity <= 0 || !Number.isInteger(quantity)) {
    throw new Error('Quantity must be a positive integer.');
  }
  if (!reserveStock(product.sku, quantity)) {
    throw new Error(\`Insufficient stock for \${product.sku}\`);
  }

  const rawSubtotal = product.priceCents * quantity;
  const discount = userTier === 'vip' && rawSubtotal >= 10000 ? applyPercent(rawSubtotal, 0.1) : 0;
  const subtotalCents = rawSubtotal - discount;
  const taxCents = applyPercent(subtotalCents, taxRate);
  const totalCents = subtotalCents + taxCents;

  sequence += 1;
  const order: Order = {
    id: \`ORD-\${sequence}\`,
    sku: product.sku,
    quantity,
    subtotalCents,
    taxCents,
    totalCents,
    status: 'pending_payment',
  };

  ORDER_STORE.set(order.id, order);

  const payment = authorizePayment(order.id, totalCents, userTier === 'vip' ? 'priority' : 'standard');
  order.paymentRef = payment.reference;
  order.status = payment.approved ? 'paid' : 'failed';
  return order;
}

export function getOrderSummary(orderId: string): Order {
  const order = ORDER_STORE.get(orderId);
  if (!order) {
    throw new Error(\`Order not found: \${orderId}\`);
  }
  return order;
}

export function updateOrderStatus(orderId: string, status: Order['status'], paymentRef?: string): void {
  const order = ORDER_STORE.get(orderId);
  if (!order) {
    return;
  }
  order.status = status;
  if (paymentRef) {
    order.paymentRef = paymentRef;
  }
}

export function formatReceipt(orderId: string): string {
  const order = getOrderSummary(orderId);
  const state = order.status === 'paid' ? 'PAID' : order.status === 'failed' ? 'FAILED' : 'PENDING';
  return \`\${order.id} [\${state}] \${formatMoney(order.totalCents, 'USD')}\`;
}
`
    ),
    makeFile(
      'src/payments.ts',
      `import { getOrderSummary, updateOrderStatus } from './orders';
import { applyPercent, formatMoney } from './utils/currency';

export interface PaymentResult {
  approved: boolean;
  reference: string;
  feeCents: number;
}

export function authorizePayment(
  orderId: string,
  amountCents: number,
  lane: 'standard' | 'priority'
): PaymentResult {
  if (amountCents <= 0) {
    return { approved: false, reference: 'invalid-amount', feeCents: 0 };
  }
  const limit = lane === 'priority' ? 500000 : 200000;
  const approved = amountCents <= limit;
  const feeRate = lane === 'priority' ? 0.022 : 0.029;
  const feeCents = applyPercent(amountCents, feeRate);
  const reference = \`PAY-\${orderId}-\${approved ? 'OK' : 'DECLINED'}\`;

  return { approved, reference, feeCents };
}

export function settlePaymentCallback(orderId: string, reference: string, settled: boolean): string {
  const order = getOrderSummary(orderId);
  if (!order) {
    throw new Error('Missing order during settlement callback.');
  }
  if (settled && order.status !== 'paid') {
    updateOrderStatus(orderId, 'paid', reference);
    return \`Settled \${formatMoney(order.totalCents, 'USD')}\`;
  }
  if (!settled) {
    updateOrderStatus(orderId, 'failed', reference);
    return \`Failed \${orderId}\`;
  }
  return \`Already paid \${orderId}\`;
}
`
    ),
    makeFile(
      'src/legacy/promo.ts',
      `import { applyPercent } from '../utils/currency';

export interface LegacyCoupon {
  code: string;
  percentOff: number;
  minSpendCents: number;
  expiresYear: number;
}

const ARCHIVED_COUPONS: LegacyCoupon[] = [
  { code: 'LAUNCH2021', percentOff: 0.15, minSpendCents: 5000, expiresYear: 2022 },
  { code: 'WINTER2022', percentOff: 0.2, minSpendCents: 10000, expiresYear: 2023 },
];

export function evaluateLegacyCoupon(code: string, subtotalCents: number, year: number): number {
  const match = ARCHIVED_COUPONS.find((coupon) => coupon.code === code.toUpperCase());
  if (!match || year > match.expiresYear || subtotalCents < match.minSpendCents) {
    return 0;
  }
  return applyPercent(subtotalCents, match.percentOff);
}
`
    ),
    makeFile(
      'src/__tests__/catalog.test.ts',
      `import { getProduct, listProducts } from '../catalog';

export function runCatalogChecks(): boolean {
  const all = listProducts();
  const keyboard = getProduct('KB-65');
  return all.length === 3 && keyboard !== undefined && keyboard.priceCents === 14900;
}
`
    ),
  ];
}

export const SAMPLE_GO_MOD = `module github.com/sample/sample-go

go 1.22

require github.com/gin-gonic/gin v1.10.0
`;

export const SAMPLE_GO_REPO_INFO: RepoInfo = {
  owner: 'sample',
  name: 'sample-go',
  fullName: 'sample/sample-go',
  description:
    'Built-in 6-file Go service fixture with go.mod module resolution, one circular package import (orders <-> payments), and one dead-code candidate (internal/legacy/coupon.go).',
  defaultBranch: 'main',
  analyzedBranch: 'main',
  url: 'https://github.com/sample/sample-go',
  isSample: true,
  sourceKind: 'sample',
  stars: null,
  language: 'Go',
  sizeKb: 6,
  updatedAt: null,
};

export function getSampleGoFiles(): SourceFile[] {
  return [
    makeFile(
      'cmd/api/main.go',
      `package main

import (
	"fmt"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/sample/sample-go/internal/catalog"
	"github.com/sample/sample-go/internal/orders"
)

func main() {
	item := catalog.FindSKU("KB-65")
	if item == "" {
		fmt.Println("missing default SKU")
		return
	}
	res := orders.PlaceOrder(item, 2)
	_ = http.StatusOK
	_ = gin.Version
	fmt.Println(res)
}
`,
      'go'
    ),
    makeFile(
      'internal/catalog/catalog.go',
      `package catalog

import "strings"

type Product struct {
	SKU   string
	Price int
}

func FindSKU(sku string) string {
	clean := strings.TrimSpace(sku)
	if clean == "" {
		return ""
	}
	return strings.ToUpper(clean)
}
`,
      'go'
    ),
    makeFile(
      'internal/orders/orders.go',
      `package orders

import (
	"fmt"

	"github.com/sample/sample-go/internal/catalog"
	"github.com/sample/sample-go/internal/payments"
)

func PlaceOrder(sku string, qty int) string {
	if qty <= 0 || sku == "" {
		return "invalid"
	}
	code := catalog.FindSKU(sku)
	if !payments.Authorize(code, qty*100) {
		return "declined"
	}
	return fmt.Sprintf("paid:%s", code)
}

func LookupStatus(id string) string {
	if id == "" {
		return "unknown"
	}
	return "paid"
}
`,
      'go'
    ),
    makeFile(
      'internal/payments/payments.go',
      `package payments

import (
	"errors"

	"github.com/sample/sample-go/internal/orders"
)

var ErrDeclined = errors.New("payment declined")

func Authorize(sku string, cents int) bool {
	if cents <= 0 || sku == "" {
		return false
	}
	return orders.LookupStatus(sku) != ""
}
`,
      'go'
    ),
    makeFile(
      'internal/legacy/coupon.go',
      `package legacy

import "strings"

func NormalizePromo(code string) string {
	if code == "" {
		return ""
	}
	return strings.TrimSpace(strings.ToUpper(code))
}
`,
      'go'
    ),
    makeFile(
      'internal/orders/orders_test.go',
      `package orders

import "testing"

func TestPlaceOrder(t *testing.T) {
	if got := PlaceOrder("kb-65", 1); got == "" {
		t.Fatal("expected order output")
	}
}
`,
      'go'
    ),
  ];
}

export const SAMPLE_JAVA_REPO_INFO: RepoInfo = {
  owner: 'sample',
  name: 'sample-java',
  fullName: 'sample/sample-java',
  description:
    'Built-in 7-file Java service fixture with Maven package resolution, one circular dependency (OrderService <-> PaymentService), and one dead-code candidate (LegacyDiscount.java).',
  defaultBranch: 'main',
  analyzedBranch: 'main',
  url: 'https://github.com/sample/sample-java',
  isSample: true,
  sourceKind: 'sample',
  stars: null,
  language: 'Java',
  sizeKb: 7,
  updatedAt: null,
};

export function getSampleJavaFiles(): SourceFile[] {
  return [
    makeFile(
      'src/main/java/com/sample/shop/Application.java',
      `package com.sample.shop;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import com.sample.shop.service.CatalogService;
import com.sample.shop.service.OrderService;

@SpringBootApplication
public class Application {
  public static void main(String[] args) {
    CatalogService catalog = new CatalogService();
    OrderService orders = new OrderService();
    if (catalog.hasStock("KB-65")) {
      orders.submit("KB-65", 1);
    }
    SpringApplication.run(Application.class, args);
  }
}
`,
      'java'
    ),
    makeFile(
      'src/main/java/com/sample/shop/model/Order.java',
      `package com.sample.shop.model;

import java.math.BigDecimal;

public class Order {
  private final String sku;
  private final BigDecimal total;

  public Order(String sku, BigDecimal total) {
    this.sku = sku;
    this.total = total;
  }

  public String getSku() {
    return sku;
  }

  public BigDecimal getTotal() {
    return total;
  }
}
`,
      'java'
    ),
    makeFile(
      'src/main/java/com/sample/shop/service/CatalogService.java',
      `package com.sample.shop.service;

import java.util.List;
import com.sample.shop.model.Order;

public class CatalogService {
  public boolean hasStock(String sku) {
    List<String> available = List.of("KB-65", "MS-WL");
    return sku != null && available.contains(sku);
  }

  public String describe(Order order) {
    return order == null ? "" : order.getSku();
  }
}
`,
      'java'
    ),
    makeFile(
      'src/main/java/com/sample/shop/service/OrderService.java',
      `package com.sample.shop.service;

import java.math.BigDecimal;
import com.sample.shop.model.Order;
import com.sample.shop.service.PaymentService;

public class OrderService {
  public Order submit(String sku, int qty) {
    if (qty <= 0 || sku == null) {
      throw new IllegalArgumentException("invalid order");
    }
    PaymentService payments = new PaymentService();
    BigDecimal amount = BigDecimal.valueOf(qty * 99L);
    return payments.charge(new Order(sku, amount))
        ? new Order(sku, amount)
        : null;
  }

  public boolean isOpen(Order order) {
    return order != null && order.getTotal().signum() > 0;
  }
}
`,
      'java'
    ),
    makeFile(
      'src/main/java/com/sample/shop/service/PaymentService.java',
      `package com.sample.shop.service;

import java.util.Objects;
import com.sample.shop.model.Order;
import com.sample.shop.service.OrderService;

public class PaymentService {
  public boolean charge(Order order) {
    Objects.requireNonNull(order);
    OrderService orders = new OrderService();
    return orders.isOpen(order);
  }
}
`,
      'java'
    ),
    makeFile(
      'src/main/java/com/sample/shop/legacy/LegacyDiscount.java',
      `package com.sample.shop.legacy;

import java.math.BigDecimal;

public class LegacyDiscount {
  public BigDecimal compute(BigDecimal subtotal) {
    if (subtotal == null || subtotal.signum() <= 0) {
      return BigDecimal.ZERO;
    }
    return subtotal.multiply(BigDecimal.valueOf(0.10));
  }
}
`,
      'java'
    ),
    makeFile(
      'src/test/java/com/sample/shop/OrderServiceTest.java',
      `package com.sample.shop;

import org.junit.jupiter.api.Test;
import com.sample.shop.service.OrderService;

public class OrderServiceTest {
  @Test
  void submitsOrder() {
    OrderService svc = new OrderService();
    svc.submit("KB-65", 1);
  }
}
`,
      'java'
    ),
  ];
}

export const SAMPLE_CARGO_TOML = `[package]
name = "sample-rust"
version = "0.1.0"
edition = "2021"

[dependencies]
serde = { version = "1.0", features = ["derive"] }
thiserror = "1.0"
`;

export const SAMPLE_RUST_REPO_INFO: RepoInfo = {
  owner: 'sample',
  name: 'sample-rust',
  fullName: 'sample/sample-rust',
  description:
    'Built-in 6-file Rust crate fixture with Cargo.toml dependency classification, one circular dependency (orders <-> payments), and one dead-code candidate (src/legacy_promo.rs).',
  defaultBranch: 'main',
  analyzedBranch: 'main',
  url: 'https://github.com/sample/sample-rust',
  isSample: true,
  sourceKind: 'sample',
  stars: null,
  language: 'Rust',
  sizeKb: 5,
  updatedAt: null,
};

export function getSampleRustFiles(): SourceFile[] {
  return [
    makeFile(
      'src/main.rs',
      `mod catalog;
mod orders;
mod payments;

use std::env;
use crate::catalog::find_price;
use crate::orders::submit_order;

fn main() {
    let sku = env::args().nth(1).unwrap_or_else(|| "KB-65".to_string());
    if let Some(cents) = find_price(&sku) {
        let _ = submit_order(&sku, cents);
    }
}
`,
      'rust'
    ),
    makeFile(
      'src/catalog.rs',
      `use std::collections::HashMap;

pub fn find_price(sku: &str) -> Option<u64> {
    let mut prices = HashMap::new();
    prices.insert("KB-65", 14900_u64);
    prices.insert("MS-WL", 8900_u64);
    prices.get(sku).copied()
}
`,
      'rust'
    ),
    makeFile(
      'src/orders.rs',
      `use serde::Serialize;
use crate::catalog::find_price;
use crate::payments::authorize_charge;

#[derive(Serialize)]
pub struct OrderSummary {
    pub sku: String,
    pub total_cents: u64,
}

pub fn submit_order(sku: &str, amount: u64) -> Option<OrderSummary> {
    if amount == 0 && find_price(sku).is_none() {
        return None;
    }
    if authorize_charge(sku, amount) {
        Some(OrderSummary { sku: sku.to_string(), total_cents: amount })
    } else {
        None
    }
}

pub fn is_valid_sku(sku: &str) -> bool {
    !sku.trim().is_empty()
}
`,
      'rust'
    ),
    makeFile(
      'src/payments.rs',
      `use thiserror::Error;
use crate::orders::is_valid_sku;

#[derive(Debug, Error)]
pub enum PaymentError {
    #[error("invalid sku")]
    InvalidSku,
}

pub fn authorize_charge(sku: &str, cents: u64) -> bool {
    match cents {
        0 => false,
        _ if is_valid_sku(sku) => true,
        _ => false,
    }
}
`,
      'rust'
    ),
    makeFile(
      'src/legacy_promo.rs',
      `use std::cmp::min;

pub fn legacy_discount(cents: u64) -> u64 {
    if cents < 5000 {
        return 0;
    }
    min(cents / 10, 2500)
}
`,
      'rust'
    ),
    makeFile(
      'tests/checkout_test.rs',
      `use serde::Serialize;

#[derive(Serialize)]
struct SmokeCase {
    ok: bool,
}

#[test]
fn smoke() {
    let item = SmokeCase { ok: true };
    assert!(item.ok);
}
`,
      'rust'
    ),
  ];
}

