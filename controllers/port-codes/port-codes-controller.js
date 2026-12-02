const db = require("../../sql-connection");

const PORT_TYPES = ["SEA", "AIR"];

const isValidId = (id) => /^\d+$/.test(id) && Number(id) > 0;
const isValidPortType = (type) => PORT_TYPES.includes(type);

const handlePortCodeError = (error, res, operation) => {
  console.error(`${operation} Port Code Error:`, error);

  if (error.code === "ER_DUP_ENTRY") {
    return res.status(409).json({
      success: false,
      message: "A port code with this type and code already exists",
    });
  }

  return res.status(500).json({
    success: false,
    message: `${operation} port code failed`,
    error: error.message,
  });
};

exports.createPortCode = async (req, res) => {
  try {
    const { type, code, name } = req.body;

    if (!isValidPortType(type) || typeof code !== "string" || !code.trim()) {
      return res.status(400).json({
        success: false,
        message: "A valid type (SEA or AIR) and code are required",
      });
    }

    const normalizedCode = code.trim();
    if (normalizedCode.length > 255) {
      return res.status(400).json({
        success: false,
        message: "Code must be 255 characters or fewer",
      });
    }

    const normalizedName = name.trim();
    if (normalizedName.length > 255) {
      return res.status(400).json({
        success: false,
        message: "Name must be 255 characters or fewer",
      });
    }

    const [result] = await db.query(
      "INSERT INTO port_codes (type, code, name) VALUES (?, ?, ?)",
      [type, normalizedCode, normalizedName],
    );

    return res.status(201).json({
      success: true,
      message: "Port code created successfully",
      data: {
        id: result.insertId,
        type,
        code: normalizedCode,
        name: normalizedName,
      },
    });
  } catch (error) {
    return handlePortCodeError(error, res, "Create");
  }
};

exports.getAllPortCodes = async (req, res) => {
  try {
    const [rows] = await db.query(
      "SELECT id, type, code, name, created_at FROM port_codes ORDER BY id DESC",
    );

    return res.status(200).json({
      success: true,
      data: rows,
    });
  } catch (error) {
    return handlePortCodeError(error, res, "Fetch");
  }
};

exports.getPortCodeById = async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidId(id)) {
      return res.status(400).json({
        success: false,
        message: "A valid port code ID is required",
      });
    }

    const [rows] = await db.query(
      "SELECT id, type, code, name, created_at FROM port_codes WHERE id = ?",
      [id],
    );

    if (rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Port code not found",
      });
    }

    return res.status(200).json({
      success: true,
      data: rows[0],
    });
  } catch (error) {
    return handlePortCodeError(error, res, "Fetch");
  }
};

exports.updatePortCode = async (req, res) => {
  try {
    const { id } = req.params;
    const { type, code, name } = req.body;

    if (!isValidId(id)) {
      return res.status(400).json({
        success: false,
        message: "A valid port code ID is required",
      });
    }

    if (!isValidPortType(type) || typeof code !== "string" || !code.trim()) {
      return res.status(400).json({
        success: false,
        message: "A valid type (SEA or AIR) and code are required",
      });
    }

    const normalizedCode = code.trim();
    if (normalizedCode.length > 255) {
      return res.status(400).json({
        success: false,
        message: "Code must be 255 characters or fewer",
      });
    }

    const normalizedName = name.trim();
    if (normalizedName.length > 255) {
      return res.status(400).json({
        success: false,
        message: "Name must be 255 characters or fewer",
      });
    }

    const [result] = await db.query(
      "UPDATE port_codes SET type = ?, code = ?, name = ? WHERE id = ?",
      [type, normalizedCode, normalizedName, id],
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "Port code not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Port code updated successfully",
    });
  } catch (error) {
    return handlePortCodeError(error, res, "Update");
  }
};

exports.deletePortCode = async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidId(id)) {
      return res.status(400).json({
        success: false,
        message: "A valid port code ID is required",
      });
    }

    const [result] = await db.query("DELETE FROM port_codes WHERE id = ?", [
      id,
    ]);

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "Port code not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Port code deleted successfully",
    });
  } catch (error) {
    return handlePortCodeError(error, res, "Delete");
  }
};
