DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS products;
DROP TABLE IF EXISTS categories;
DROP TABLE IF EXISTS customers;

CREATE TABLE customers (
  org_id text NOT NULL,
  customer_id bigint GENERATED ALWAYS AS IDENTITY,
  name text NOT NULL,
  email text NOT NULL,
  city text NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email),
  CHECK (length(trim(name)) > 0),
  CHECK (length(trim(email)) > 3),
  CHECK (length(trim(city)) > 0)
);

CREATE TABLE categories (
  org_id text NOT NULL,
  category_id bigint GENERATED ALWAYS AS IDENTITY,
  name text NOT NULL,
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name),
  CHECK (length(trim(name)) > 0)
);

CREATE TABLE products (
  org_id text NOT NULL,
  product_id bigint GENERATED ALWAYS AS IDENTITY,
  category_id bigint NOT NULL,
  name text NOT NULL,
  catalog_price numeric(10,2) NOT NULL,
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  CHECK (catalog_price >= 0),
  FOREIGN KEY (org_id, category_id) REFERENCES categories(org_id, category_id)
);

CREATE TABLE orders (
  org_id text NOT NULL,
  order_id bigint NOT NULL,
  customer_id bigint NOT NULL,
  order_date date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)
);

CREATE TABLE order_items (
  org_id text NOT NULL,
  order_id bigint NOT NULL,
  line_no integer NOT NULL,
  product_id bigint NOT NULL,
  quantity integer NOT NULL,
  unit_price numeric(10,2) NOT NULL,
  PRIMARY KEY (org_id, order_id, line_no),
  CHECK (quantity > 0),
  CHECK (unit_price >= 0),
  FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, product_id)
);

INSERT INTO customers (org_id, name, email, city)
SELECT org_id, customer_name, customer_email, MIN(customer_city)
FROM staging.orders_2nf
GROUP BY org_id, customer_name, customer_email;

INSERT INTO categories (org_id, name)
SELECT DISTINCT org_id, category_name
FROM staging.order_lines_2nf;

INSERT INTO products (org_id, category_id, name, catalog_price)
SELECT DISTINCT l.org_id, c.category_id, l.product_name, MAX(l.unit_price_at_sale)
FROM staging.order_lines_2nf l
JOIN categories c ON c.org_id = l.org_id AND c.name = l.category_name
GROUP BY l.org_id, c.category_id, l.product_name;

INSERT INTO orders (org_id, order_id, customer_id, order_date)
SELECT o.org_id, o.order_id, cu.customer_id, o.order_date
FROM staging.orders_2nf o
JOIN customers cu ON cu.org_id = o.org_id AND cu.email = o.customer_email;

INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT l.org_id, l.order_id, l.line_no, p.product_id, l.quantity, l.unit_price_at_sale
FROM staging.order_lines_2nf l
JOIN products p ON p.org_id = l.org_id AND p.name = l.product_name;
