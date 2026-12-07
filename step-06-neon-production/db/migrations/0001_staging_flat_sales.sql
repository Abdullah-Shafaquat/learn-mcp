CREATE SCHEMA IF NOT EXISTS staging;

DROP TABLE IF EXISTS staging.flat_sales;

CREATE TABLE staging.flat_sales (
  row_id integer PRIMARY KEY,
  org_id text NOT NULL,
  order_id integer NOT NULL,
  order_date date NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_names text NOT NULL,
  category_names text NOT NULL,
  unit_prices_at_sale text NOT NULL,
  quantity integer NOT NULL
);

INSERT INTO staging.flat_sales (
  row_id, org_id, order_id, order_date, customer_name, customer_email, customer_city,
  product_names, category_names, unit_prices_at_sale, quantity
) VALUES
  (1, 'demo-company', 1001, '2025-01-05', 'Karachi Foods', 'buyer@karachifoods.pk', 'Karachi', 'Basmati Rice 5kg', 'Grocery', '18.00', 10),
  (2, 'demo-company', 1001, '2025-01-05', 'Karachi Foods', 'buyer@karachifoods.pk', 'Karachi', 'Cooking Oil 3L', 'Grocery', '12.50', 5),
  (3, 'demo-company', 1002, '2025-01-12', 'Lahore Mart', 'orders@lahoremart.pk', 'Lahore', 'Tea 500g', 'Beverages', '7.00', 20),
  (4, 'demo-company', 1003, '2025-02-03', 'Karachi Foods', 'buyer@karachifoods.pk', 'Karachi', 'Basmati Rice 5kg', 'Grocery', '18.00', 8),
  (5, 'demo-company', 1004, '2025-02-18', 'Islamabad Traders', 'procurement@isbotraders.pk', 'Islamabad', 'Detergent 2kg', 'Home Care', '9.75', 12),
  (6, 'demo-company', 1005, '2025-03-07', 'Quetta Corner', 'hello@quettacorner.pk', 'Quetta', 'Tea 500g', 'Beverages', '7.00', 15),
  (7, 'demo-company', 1006, '2025-03-21', 'Lahore Mart', 'orders@lahoremart.pk', 'Lahore', 'Soap Pack', 'Home Care', '4.20', 30),
  (8, 'demo-company', 1007, '2025-04-02', 'Karachi Foods', 'buyer@karachifoods.pk', 'Karachi', 'Cooking Oil 3L', 'Grocery', '13.00', 6),
  (9, 'demo-company', 1008, '2025-04-15', 'Multan Wholesale', 'buy@multanwholesale.pk', 'Multan', 'Basmati Rice 5kg', 'Grocery', '18.50', 25),
  (10, 'demo-company', 1009, '2025-05-01', 'Islamabad Traders', 'procurement@isbotraders.pk', 'Islamabad', 'Tea 500g|Sugar 1kg', 'Beverages|Grocery', '7.20|2.10', 10),
  (11, 'demo-company', 1010, '2025-05-20', 'Quetta Corner', 'hello@quettacorner.pk', 'Quetta', 'Basmati Rice 5kg', 'Grocery', '19.00', 7),
  (12, 'demo-company', 1011, '2025-06-06', 'Lahore Mart', 'orders@lahoremart.pk', 'Lahore', 'Detergent 2kg', 'Home Care', '9.90', 9),
  (13, 'demo-company', 1012, '2025-06-22', 'Karachi Foods', 'buyer@karachifoods.pk', 'Karachi Central', 'Sugar 1kg', 'Grocery', '2.00', 40),
  (14, 'demo-company', 1013, '2025-07-03', 'Multan Wholesale', 'buy@multanwholesale.pk', 'Multan', 'Soap Pack', 'Home Care', '4.30', 50),
  (15, 'demo-company', 1014, '2025-07-19', 'Islamabad Traders', 'procurement@isbotraders.pk', 'Islamabad', 'Basmati Rice 5kg', 'Grocery', '19.00', 11),
  (16, 'demo-company', 1015, '2025-08-08', 'Quetta Corner', 'hello@quettacorner.pk', 'Quetta', 'Cooking Oil 3L', 'Grocery', '13.50', 4),
  (17, 'demo-company', 1016, '2025-08-24', 'Lahore Mart', 'orders@lahoremart.pk', 'Lahore', 'Tea 500g', 'Beverages', '7.50', 18),
  (18, 'demo-company', 1017, '2025-09-10', 'Multan Wholesale', 'buy@multanwholesale.pk', 'Multan', 'Detergent 2kg|Soap Pack', 'Home Care|Home Care', '10.00|4.50', 8),
  (19, 'demo-company', 1018, '2025-10-04', 'Karachi Foods', 'buyer@karachifoods.pk', 'Karachi', 'Tea 500g', 'Beverages', '7.50', 16),
  (20, 'demo-company', 1019, '2025-11-11', 'Islamabad Traders', 'procurement@isbotraders.pk', 'Islamabad', 'Sugar 1kg', 'Grocery', '2.20', 35),
  (21, 'demo-company', 1020, '2025-12-15', 'Lahore Mart', 'orders@lahoremart.pk', 'Lahore', 'Basmati Rice 5kg', 'Grocery', '19.50', 14);
