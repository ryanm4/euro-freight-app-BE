const db = require("../../sql-connection");

const isValidId = (id) => /^\d+$/.test(id) && Number(id) > 0;

const validateFlightFields = ({ flight_number, airline, local_agent }) => {
  if (
    typeof flight_number !== "string" ||
    !flight_number.trim() ||
    flight_number.trim().length > 50 ||
    typeof airline !== "string" ||
    !airline.trim() ||
    airline.trim().length > 150
  ) {
    return "A flight number (up to 50 characters) and airline (up to 150 characters) are required";
  }

  if (local_agent !== undefined && local_agent !== null && typeof local_agent !== "string") {
    return "Local agent must be a string or null";
  }

  return null;
};

const handleFlightError = (error, res, operation) => {
  console.error(`${operation} Flight Error:`, error);
  return res.status(500).json({
    success: false,
    message: `${operation} flight failed`,
    error: error.message,
  });
};

exports.createFlight = async (req, res) => {
  try {
    const { flight_number, airline, local_agent } = req.body;
    const validationError = validateFlightFields(req.body);

    if (validationError) {
      return res.status(400).json({ success: false, message: validationError });
    }

    const normalizedFlightNumber = flight_number.trim();
    const normalizedAirline = airline.trim();
    const normalizedLocalAgent =
      typeof local_agent === "string" ? local_agent.trim() || null : null;

    const [result] = await db.query(
      "INSERT INTO flights (flight_number, airline, local_agent) VALUES (?, ?, ?)",
      [normalizedFlightNumber, normalizedAirline, normalizedLocalAgent],
    );

    return res.status(201).json({
      success: true,
      message: "Flight created successfully",
      data: {
        id: result.insertId,
        flight_number: normalizedFlightNumber,
        airline: normalizedAirline,
        local_agent: normalizedLocalAgent,
      },
    });
  } catch (error) {
    return handleFlightError(error, res, "Create");
  }
};

exports.getAllFlights = async (req, res) => {
  try {
    const [rows] = await db.query(
      "SELECT id, flight_number, airline, local_agent, created_at FROM flights ORDER BY id DESC",
    );

    return res.status(200).json({
      success: true,
      data: rows,
    });
  } catch (error) {
    return handleFlightError(error, res, "Fetch");
  }
};

exports.getFlightById = async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidId(id)) {
      return res.status(400).json({
        success: false,
        message: "A valid flight ID is required",
      });
    }

    const [rows] = await db.query(
      "SELECT id, flight_number, airline, local_agent, created_at FROM flights WHERE id = ?",
      [id],
    );

    if (rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Flight not found",
      });
    }

    return res.status(200).json({ success: true, data: rows[0] });
  } catch (error) {
    return handleFlightError(error, res, "Fetch");
  }
};

exports.updateFlight = async (req, res) => {
  try {
    const { id } = req.params;
    const { flight_number, airline, local_agent } = req.body;

    if (!isValidId(id)) {
      return res.status(400).json({
        success: false,
        message: "A valid flight ID is required",
      });
    }

    const validationError = validateFlightFields(req.body);
    if (validationError) {
      return res.status(400).json({ success: false, message: validationError });
    }

    const [result] = await db.query(
      "UPDATE flights SET flight_number = ?, airline = ?, local_agent = ? WHERE id = ?",
      [
        flight_number.trim(),
        airline.trim(),
        typeof local_agent === "string" ? local_agent.trim() || null : null,
        id,
      ],
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "Flight not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Flight updated successfully",
    });
  } catch (error) {
    return handleFlightError(error, res, "Update");
  }
};

exports.deleteFlight = async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidId(id)) {
      return res.status(400).json({
        success: false,
        message: "A valid flight ID is required",
      });
    }

    const [result] = await db.query("DELETE FROM flights WHERE id = ?", [id]);

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "Flight not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Flight deleted successfully",
    });
  } catch (error) {
    return handleFlightError(error, res, "Delete");
  }
};
