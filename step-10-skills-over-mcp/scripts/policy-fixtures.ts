export type PolicyDocument = {
  id: string;
  name: string;
  rules: string[];
};

export const sharedCompanyPolicies: PolicyDocument[] = [
  {
    id: "discounts",
    name: "discounts.md",
    rules: [
      "New customers may receive a discount of up to 10 percent during their first 30 days.",
      "Sales representatives may approve discounts up to 15 percent for established customers.",
      "Discounts above 15 percent require an administrator's written approval before the order is placed.",
      "Promotional discounts cannot be combined with contract pricing.",
    ],
  },
  {
    id: "returns",
    name: "returns.md",
    rules: [
      "Unopened products may be returned within 30 days of delivery with the original receipt.",
      "Opened products may be returned only when defective and must include their serial number.",
      "Custom-printed labels and receipt paper are final sale unless the goods are defective.",
    ],
  },
  {
    id: "credit-terms",
    name: "credit-terms.md",
    rules: [
      "New customers pay before shipment until three orders have been completed.",
      "Approved established customers receive net 30 payment terms.",
      "An overdue balance pauses new shipments until the account is current.",
    ],
  },
];

export const enterpriseCompanyPolicies: PolicyDocument[] = [
  {
    id: "discounts",
    name: "discounts.md",
    rules: [
      "New customers may receive a discount of up to 5 percent during their first 60 days.",
      "Sales representatives may approve discounts up to 12 percent for established customers.",
      "Discounts above 12 percent require an administrator's written approval before the order is placed.",
      "Promotional discounts cannot be combined with negotiated enterprise pricing.",
    ],
  },
  {
    id: "returns",
    name: "returns.md",
    rules: [
      "Unopened products may be returned within 45 days of delivery with the original receipt.",
      "Opened products may be returned only when defective and must include their serial number.",
      "Custom-printed labels and receipt paper are final sale unless the goods are defective.",
    ],
  },
  {
    id: "credit-terms",
    name: "credit-terms.md",
    rules: [
      "New customers pay before shipment until five orders have been completed.",
      "Approved established customers receive net 45 payment terms.",
      "An overdue balance pauses new shipments until the account is current.",
    ],
  },
];
