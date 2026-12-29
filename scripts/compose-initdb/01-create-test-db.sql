-- Creates the separate integration-test database on first container start.
-- The test suite additionally refuses any database name that does not end in _test.
CREATE DATABASE orders_test OWNER orders;
