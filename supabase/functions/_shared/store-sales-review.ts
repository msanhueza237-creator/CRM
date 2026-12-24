export type StoreSale = {
  order: string;
  paidOn: string | null;
  amount: number | null;
  delivery: string;
  reason: "missing" | "identity" | "ambiguous" | "cancelled" | "invalid" | "candidate" | "journal" | "credit";
  references: string[];
};

export type StoreSalesReview = {
  ordersAt: string;
  factoAt: string;
  today: string;
  rows: StoreSale[];
};
