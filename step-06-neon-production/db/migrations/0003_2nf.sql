DROP TABLE IF EXISTS staging.order_lines_2nf;
DROP TABLE IF EXISTS staging.orders_2nf;

CREATE TABLE staging.orders_2nf (
  org_id text NOT NULL,
  order_id integer NOT NULL,
  order_date date NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE staging.order_lines_2nf (
  org_id text NOT NULL,
  order_id integer NOT NULL,
  line_no integer NOT NULL,
  product_name text NOT NULL,
  category_name text NOT NULL,
  unit_price_at_sale numeric(10,2) NOT NULL,
  quantity integer NOT NULL,
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id) REFERENCES staging.orders_2nf(org_id, order_id)
);

INSERT INTO staging.orders_2nf (org_id, order_id, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT org_id, order_id, order_date, customer_name, customer_email, customer_city
FROM staging.flat_sales_1nf;

INSERT INTO staging.order_lines_2nf (org_id, order_id, line_no, product_name, category_name, unit_price_at_sale, quantity)
SELECT org_id, order_id, line_no, product_name, category_name, unit_price_at_sale, quantity
FROM staging.flat_sales_1nf;
