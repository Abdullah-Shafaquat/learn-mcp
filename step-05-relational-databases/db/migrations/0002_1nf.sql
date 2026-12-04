DROP TABLE IF EXISTS staging.flat_sales_1nf;

CREATE TABLE staging.flat_sales_1nf (
  org_id text NOT NULL,
  order_id integer NOT NULL,
  line_no integer NOT NULL,
  order_date date NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_name text NOT NULL,
  category_name text NOT NULL,
  unit_price_at_sale numeric(10,2) NOT NULL,
  quantity integer NOT NULL,
  PRIMARY KEY (org_id, order_id, line_no)
);

INSERT INTO staging.flat_sales_1nf (
  org_id, order_id, line_no, order_date, customer_name, customer_email, customer_city,
  product_name, category_name, unit_price_at_sale, quantity
)
SELECT
  org_id,
  order_id,
  row_number() OVER (PARTITION BY org_id, order_id ORDER BY row_id, line_no_in_row)::integer AS line_no,
  order_date,
  customer_name,
  customer_email,
  customer_city,
  product_name,
  category_name,
  unit_price_at_sale,
  quantity
FROM (
  SELECT
    f.row_id,
    f.org_id,
    f.order_id,
    g.line_no_in_row,
    f.order_date,
    f.customer_name,
    f.customer_email,
    f.customer_city,
    split_part(f.product_names, '|', g.line_no_in_row) AS product_name,
    split_part(f.category_names, '|', g.line_no_in_row) AS category_name,
    split_part(f.unit_prices_at_sale, '|', g.line_no_in_row)::numeric(10,2) AS unit_price_at_sale,
    f.quantity
  FROM staging.flat_sales f
  CROSS JOIN LATERAL generate_series(1, GREATEST(1, array_length(string_to_array(f.product_names, '|'), 1))) AS g(line_no_in_row)
) expanded;
