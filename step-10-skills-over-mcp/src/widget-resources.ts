import type { McpServer } from "@modelcontextprotocol/server";
import {
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import ordersTableHtml from "../dist/widgets/orders-table/index.html?raw";
import salesChartHtml from "../dist/widgets/sales-chart/index.html?raw";
import orderFormHtml from "../dist/widgets/order-form/index.html?raw";

export const ORDERS_TABLE_URI = "ui://stockroom/orders-table.html";
export const SALES_CHART_URI = "ui://stockroom/sales-chart.html";
export const ORDER_FORM_URI = "ui://stockroom/order-form.html";

const resources = [
  {
    name: "Stockroom orders table",
    uri: ORDERS_TABLE_URI,
    html: ordersTableHtml,
    description: "A paginated table for the signed-in company's sales orders.",
  },
  {
    name: "Stockroom sales chart",
    uri: SALES_CHART_URI,
    html: salesChartHtml,
    description: "A revenue chart grouped by month, product or customer.",
  },
  {
    name: "Stockroom order form",
    uri: ORDER_FORM_URI,
    html: orderFormHtml,
    description: "An interactive form that searches the catalog and submits an order.",
  },
] as const;

export function registerWidgetResources(server: McpServer): void {
  for (const resource of resources) {
    registerAppResource(
      server,
      resource.name,
      resource.uri,
      {
        description: resource.description,
        mimeType: RESOURCE_MIME_TYPE,
        _meta: { ui: { prefersBorder: true } },
      },
      async () => ({
        contents: [
          {
            uri: resource.uri,
            mimeType: RESOURCE_MIME_TYPE,
            text: resource.html,
            _meta: { ui: { prefersBorder: true } },
          },
        ],
      }),
    );
  }
}
