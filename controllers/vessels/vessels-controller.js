const db = require("../../sql-connection");

const isValidId = (id) => /^\d+$/.test(id) && Number(id) > 0;

const validateVesselFields = ({ code, name, imo_no, local_agent }) => {
  if (
    typeof code !== "string" ||
    !code.trim() ||
    code.trim().length > 50 ||
    typeof name !== "string" ||
    !name.trim() ||
    name.trim().length > 150
  ) {
    return "A code (up to 50 characters) and name (up to 150 characters) are required";
  }

  if (imo_no !== undefined && imo_no !== null && typeof imo_no !== "string") {
    return "IMO number must be a string or null";
  }

  if (typeof imo_no === "string" && imo_no.trim().length > 20) {
    return "IMO number must be 20 characters or fewer";
  }

  if (
    local_agent !== undefined &&
    local_agent !== null &&
    typeof local_agent !== "string"
  ) {
    return "Local agent must be a string or null";
  }

  return null;
};

const handleVesselError = (error, res, operation) => {
  console.error(`${operation} Vessel Error:`, error);
  return res.status(500).json({
    success: false,
    message: `${operation} vessel failed`,
    error: error.message,
  });
};

exports.createVessel = async (req, res) => {
  try {
    const body = req.body || {};
    const { code, name, imo_no, local_agent } = body;
    const validationError = validateVesselFields(body);

    if (validationError) {
      return res.status(400).json({ success: false, message: validationError });
    }

    const normalizedCode = code.trim();
    const normalizedName = name.trim();
    const normalizedImoNo = typeof imo_no === "string" ? imo_no.trim() || null : null;
    const normalizedLocalAgent =
      typeof local_agent === "string" ? local_agent.trim() || null : null;

    const [result] = await db.query(
      "INSERT INTO vessels (code, name, imo_no, local_agent) VALUES (?, ?, ?, ?)",
      [normalizedCode, normalizedName, normalizedImoNo, normalizedLocalAgent],
    );

    return res.status(201).json({
      success: true,
      message: "Vessel created successfully",
      data: {
        id: result.insertId,
        code: normalizedCode,
        name: normalizedName,
        imo_no: normalizedImoNo,
        local_agent: normalizedLocalAgent,
      },
    });
  } catch (error) {
    return handleVesselError(error, res, "Create");
  }
};

exports.getAllVessels = async (req, res) => {
  try {
    const [rows] = await db.query(
      "SELECT id, code, name, imo_no, local_agent, created_at FROM vessels ORDER BY id DESC",
    );

    return res.status(200).json({ success: true, data: rows });
  } catch (error) {
    return handleVesselError(error, res, "Fetch");
  }
};

exports.getVesselById = async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidId(id)) {
      return res.status(400).json({
        success: false,
        message: "A valid vessel ID is required",
      });
    }

    const [rows] = await db.query(
      "SELECT id, code, name, imo_no, local_agent, created_at FROM vessels WHERE id = ?",
      [id],
    );

    if (rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Vessel not found",
      });
    }

    return res.status(200).json({ success: true, data: rows[0] });
  } catch (error) {
    return handleVesselError(error, res, "Fetch");
  }
};

exports.updateVessel = async (req, res) => {
  try {
    const { id } = req.params;
    const body = req.body || {};
    const { code, name, imo_no, local_agent } = body;

    if (!isValidId(id)) {
      return res.status(400).json({
        success: false,
        message: "A valid vessel ID is required",
      });
    }

    const validationError = validateVesselFields(body);
    if (validationError) {
      return res.status(400).json({ success: false, message: validationError });
    }

    const [existing] = await db.query("SELECT id FROM vessels WHERE id = ?", [id]);
    if (existing.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Vessel not found",
      });
    }

    await db.query(
      "UPDATE vessels SET code = ?, name = ?, imo_no = ?, local_agent = ? WHERE id = ?",
      [
        code.trim(),
        name.trim(),
        typeof imo_no === "string" ? imo_no.trim() || null : null,
        typeof local_agent === "string" ? local_agent.trim() || null : null,
        id,
      ],
    );

    return res.status(200).json({
      success: true,
      message: "Vessel updated successfully",
    });
  } catch (error) {
    return handleVesselError(error, res, "Update");
  }
};

exports.deleteVessel = async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidId(id)) {
      return res.status(400).json({
        success: false,
        message: "A valid vessel ID is required",
      });
    }

    const [result] = await db.query("DELETE FROM vessels WHERE id = ?", [id]);

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "Vessel not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Vessel deleted successfully",
    });
  } catch (error) {
    return handleVesselError(error, res, "Delete");
  }
};
