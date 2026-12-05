const db = require("../../sql-connection");

// ---------- Helpers ----------

// Normalize to a unique array of integers, or return null if invalid
const normalizeTypeIds = (ids) => {
  if (!Array.isArray(ids)) return null;
  const cleaned = ids.map(Number);
  if (cleaned.some((n) => !Number.isInteger(n) || n <= 0)) return null;
  return [...new Set(cleaned)];
};

// Replace all type links for a client (must run inside a transaction)
const setClientTypes = async (conn, clientId, typeIds) => {
  await conn.query(
    "DELETE FROM freight_tracking_app.client_client_types WHERE client_id = ?",
    [clientId],
  );

  if (typeIds.length > 0) {
    await conn.query(
      "INSERT INTO freight_tracking_app.client_client_types (client_id, client_type_id) VALUES ?",
      [typeIds.map((typeId) => [clientId, typeId])],
    );
  }
};

// Attach client_types: [{ id, name }] to each client row
const attachClientTypes = async (clients) => {
  if (clients.length === 0) return clients;

  const [mappings] = await db.query(
    `
      SELECT cct.client_id, ct.id, ct.name
      FROM freight_tracking_app.client_client_types cct
      JOIN freight_tracking_app.client_types ct
        ON ct.id = cct.client_type_id
      WHERE cct.client_id IN (?)
      ORDER BY ct.name
    `,
    [clients.map((c) => c.id)],
  );

  const byClient = {};
  for (const m of mappings) {
    (byClient[m.client_id] ||= []).push({ id: m.id, name: m.name });
  }

  return clients.map((c) => ({ ...c, client_types: byClient[c.id] || [] }));
};

// Foreign key failure => one of the client_type_ids doesn't exist
const isInvalidTypeError = (error) =>
  error.code === "ER_NO_REFERENCED_ROW_2" ||
  error.code === "ER_NO_REFERENCED_ROW";

// ---------- Create Client ----------
exports.createClient = async (req, res) => {
  const typeIds = normalizeTypeIds(req.body.client_type_ids);

  if (!typeIds || typeIds.length === 0) {
    return res.status(400).json({
      success: false,
      message: "client_type_ids must be a non-empty array of valid IDs",
    });
  }

  const conn = await db.getConnection();

  try {
    const { name, address, contact_no, contact_person, status, created_by } =
      req.body;

    await conn.beginTransaction();

    const [result] = await conn.query(
      `
        INSERT INTO freight_tracking_app.clients (
          name,
          address,
          contact_no,
          contact_person,
          status,
          created_by,
          created_on
        ) VALUES (?, ?, ?, ?, ?, ?, NOW())
      `,
      [name, address, contact_no, contact_person, status, created_by],
    );

    await setClientTypes(conn, result.insertId, typeIds);

    await conn.commit();

    res.status(201).json({
      success: true,
      message: "Client created successfully",
      client_id: result.insertId,
    });
  } catch (error) {
    await conn.rollback();
    console.error("Create Client Error:", error);

    if (isInvalidTypeError(error)) {
      return res.status(400).json({
        success: false,
        message: "One or more client types do not exist",
      });
    }

    res.status(500).json({
      success: false,
      message: "Failed to create client",
      error: error.message,
    });
  } finally {
    conn.release();
  }
};

// ---------- Get All Clients ----------
exports.getClients = async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT *
      FROM freight_tracking_app.clients
      ORDER BY id DESC
    `);

    const data = await attachClientTypes(rows);

    res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    console.error("Get Clients Error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch clients",
      error: error.message,
    });
  }
};

// ---------- Get Client By ID ----------
exports.getClientById = async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.query(
      `
        SELECT *
        FROM freight_tracking_app.clients
        WHERE id = ?
      `,
      [id],
    );

    if (rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Client not found",
      });
    }

    const [client] = await attachClientTypes(rows);

    res.status(200).json({
      success: true,
      data: client,
    });
  } catch (error) {
    console.error("Get Client Error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch client",
      error: error.message,
    });
  }
};

// ---------- Update Client ----------
exports.updateClient = async (req, res) => {
  const { id } = req.params;

  // Optional on update: undefined = leave types unchanged
  let typeIds;
  if (req.body.client_type_ids !== undefined) {
    typeIds = normalizeTypeIds(req.body.client_type_ids);
    if (!typeIds || typeIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: "client_type_ids must be a non-empty array of valid IDs",
      });
    }
  }

  const conn = await db.getConnection();

  try {
    const { name, address, contact_no, contact_person, status, updated_by } =
      req.body;

    await conn.beginTransaction();

    const [result] = await conn.query(
      `
        UPDATE freight_tracking_app.clients
        SET
          name = ?,
          address = ?,
          contact_no = ?,
          contact_person = ?,
          status = ?,
          updated_by = ?,
          updated_on = NOW()
        WHERE id = ?
      `,
      [name, address, contact_no, contact_person, status, updated_by, id],
    );

    if (result.affectedRows === 0) {
      await conn.rollback();
      return res.status(404).json({
        success: false,
        message: "Client not found",
      });
    }

    if (typeIds) {
      await setClientTypes(conn, id, typeIds);
    }

    await conn.commit();

    res.status(200).json({
      success: true,
      message: "Client updated successfully",
    });
  } catch (error) {
    await conn.rollback();
    console.error("Update Client Error:", error);

    if (isInvalidTypeError(error)) {
      return res.status(400).json({
        success: false,
        message: "One or more client types do not exist",
      });
    }

    res.status(500).json({
      success: false,
      message: "Failed to update client",
      error: error.message,
    });
  } finally {
    conn.release();
  }
};

// ---------- Delete Client ----------
// client_client_types rows are removed automatically (ON DELETE CASCADE)
exports.deleteClient = async (req, res) => {
  try {
    const { id } = req.params;

    const [result] = await db.query(
      `
        DELETE FROM freight_tracking_app.clients
        WHERE id = ?
      `,
      [id],
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "Client not found",
      });
    }

    res.status(200).json({
      success: true,
      message: "Client deleted successfully",
    });
  } catch (error) {
    console.error("Delete Client Error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to delete client",
      error: error.message,
    });
  }
};
