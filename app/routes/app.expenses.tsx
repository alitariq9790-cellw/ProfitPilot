import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";

const categories = ["Advertising", "Shipping", "Payment fees", "Packaging", "Staff", "Warehouse", "Software", "Other"];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  let currency = "USD";
  try {
    const response = await admin.graphql(`#graphql query ExpenseShopCurrency { shop { currencyCode } }`);
    const body = await response.json();
    currency = body.data?.shop?.currencyCode ?? currency;
  } catch {
    // USD is only a fallback if Shopify's shop currency cannot be read.
  }
  const expenses = await prisma.expense.findMany({
    where: { shop: session.shop },
    orderBy: { incurredAt: "desc" },
    take: 100,
  });
  return { expenses, currency };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = String(formData.get("intent") ?? "create");

  if (intent === "delete") {
    const id = String(formData.get("id") ?? "");
    await prisma.expense.deleteMany({ where: { id, shop: session.shop } });
    return { success: true, message: "Expense deleted." };
  }

  let currency = "USD";
  try {
    const response = await admin.graphql(`#graphql query ExpenseActionShopCurrency { shop { currencyCode } }`);
    const body = await response.json();
    currency = body.data?.shop?.currencyCode ?? currency;
  } catch {
    return { success: false, message: "Could not verify the Shopify store currency. Please retry." };
  }

  const description = String(formData.get("description") ?? "").trim();
  const category = String(formData.get("category") ?? "Other");
  const amount = Number(formData.get("amount"));
  const dateValue = String(formData.get("incurredAt") ?? "");

  if (!description || description.length > 120 || !categories.includes(category) || !Number.isFinite(amount) || amount <= 0) {
    return { success: false, message: "Enter a description and a valid positive amount." };
  }

  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  const incurredAt = dateValue ? new Date(`${dateValue}T12:00:00.000Z`) : new Date();
  if (dateValue && (!datePattern.test(dateValue) || Number.isNaN(incurredAt.getTime()) || incurredAt.toISOString().slice(0, 10) !== dateValue)) {
    return { success: false, message: "Enter a real calendar date in YYYY-MM-DD format." };
  }

  await prisma.expense.create({
    data: { shop: session.shop, description, category, amount, incurredAt, currencyCode: currency },
  });
  return { success: true, message: "Expense saved." };
};

function money(value: number, currency: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
}

export default function ExpensesPage() {
  const { expenses, currency } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const storeCurrencyExpenses = expenses.filter((expense) => !expense.currencyCode || expense.currencyCode === currency);
  const foreignCurrencyExpenses = expenses.filter((expense) => expense.currencyCode && expense.currencyCode !== currency);
  const total = storeCurrencyExpenses.reduce((sum, expense) => sum + expense.amount, 0);

  return (
    <s-page heading="Expenses">
      <s-section heading="Add a business expense">
        {result && (
          <s-banner tone={result.success ? "success" : "critical"}>
            {result.message}
          </s-banner>
        )}
        <Form method="post">
          <input type="hidden" name="intent" value="create" />
          <s-stack direction="block" gap="base">
            <s-text-field label="Description" name="description" placeholder="e.g. Meta ads — November" required />
            <s-select label="Category" name="category" required>
              {categories.map((category) => <s-option key={category} value={category}>{category}</s-option>)}
            </s-select>
            <s-number-field label={`Amount (${currency})`} name="amount" min={0.01} step="0.01" required />
            <s-date-field label="Expense date" name="incurredAt" />
            <s-button variant="primary" type="submit">Add expense</s-button>
          </s-stack>
        </Form>
      </s-section>

      <s-section heading={`Recorded expenses · ${money(total, currency)}`}>
        {foreignCurrencyExpenses.length > 0 && <s-banner tone="warning" heading="Foreign-currency expenses excluded">{foreignCurrencyExpenses.length} expense(s) use a different currency and are excluded from the store-currency total. No automatic exchange-rate conversion is applied.</s-banner>}
        {expenses.length === 0 ? (
          <s-paragraph>No expenses have been added yet. Add advertising, shipping, payment fees and other operating costs to improve your profit estimate.</s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Expense</s-table-header>
              <s-table-header>Category</s-table-header>
              <s-table-header>Date</s-table-header>
              <s-table-header>Amount</s-table-header>
              <s-table-header>Action</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {expenses.map((expense) => (
                <s-table-row key={expense.id}>
                  <s-table-cell>{expense.description}</s-table-cell>
                  <s-table-cell>{expense.category}</s-table-cell>
                  <s-table-cell>{expense.incurredAt.toLocaleDateString()}</s-table-cell>
                  <s-table-cell>{money(expense.amount, expense.currencyCode || currency)}</s-table-cell>
                  <s-table-cell>
                    <Form method="post">
                      <input type="hidden" name="intent" value="delete" />
                      <input type="hidden" name="id" value={expense.id} />
                      <s-button variant="tertiary" tone="critical" type="submit">Delete</s-button>
                    </Form>
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
      <s-section slot="aside" heading="Important">
        <s-paragraph>Expenses are stored separately for each connected Shopify store. The dashboard subtracts expenses dated within its selected 30-day period.</s-paragraph>
        <s-paragraph>Expense amounts are interpreted in your Shopify store currency ({currency}). Enter expenses in that currency so the dashboard totals remain consistent.</s-paragraph>
        <s-paragraph>Enter actual courier/carrier charges as Shipping and gateway or card processing charges as Payment fees. The dashboard separately reports shipping collected from customers; it does not assume that amount equals your carrier bill.</s-paragraph>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
