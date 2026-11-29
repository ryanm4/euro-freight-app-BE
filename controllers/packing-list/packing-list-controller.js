const db = require("../../sql-connection");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { convertPackingListPdfToExcelAndJson } = require("./pdfToExcelJson");
const pdfParse = require("pdf-parse");
const { parsePackingListText, summarize } = require("./Packing-list-parser");
const { formatDateYYYYMMDD } = require("../../helpers/helper-functions");
const { PACKING_LIST_STATUSES } = require("../../types/types");

exports.createPackingList = async (req, res) => {
  const connection = await db.getConnection();

  // Coerces a value to a finite number, or returns `fallback` (null by
  // default) if it can't be — used to guard against NaN reaching mysql2,
  // which writes NaN into the query unquoted and MySQL then reads as a
  // column name (-> "Unknown column 'NaN' in 'field list'").
  const toNumber = (value, fallback = null) => {
    const n = typeof value === "number" ? value : parseFloat(value);
    return Number.isFinite(n) ? n : fallback;
  };

  try {
    await connection.beginTransaction();

    const {
      client_id,
      manufacturer_id,
      forwarder_id,
      date,
      gdn_id,
      grn_id,
      ship_to,
      document_date,
      shipping_mode, // NEW: needed to build packing_list_no
      status,
      file_url,
      total_volume,
      created_by,
      items, // parsed packing list line items, sent directly as JSON
    } = req.body;

    if (!items || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: "items is required",
      });
    }

    // Validate the numeric fields that are NOT NULL in packing_list_items
    // up front, so a single bad row returns a clear 400 instead of a raw
    // MySQL error mid-transaction.
    const invalidItems = [];
    items.forEach((r, index) => {
      const badFields = [];
      if (toNumber(r.quantity) === null) badFields.push("quantity");
      if (toNumber(r.grossWeightKg) === null) badFields.push("grossWeightKg");
      if (toNumber(r.netWeightKg) === null) badFields.push("netWeightKg");
      if (toNumber(r.cbm) === null) badFields.push("cbm");
      if (!r.poNumber) badFields.push("poNumber");
      if (!r.itemName) badFields.push("itemName");
      if (badFields.length > 0) {
        invalidItems.push({
          index,
          poNumber: r.poNumber,
          sku: r.sku,
          badFields,
        });
      }
    });

    if (invalidItems.length > 0) {
      await connection.rollback();
      return res.status(400).json({
        success: false,
        message: "Some items have missing or invalid numeric fields",
        invalidItems,
      });
    }

    // po_detail_ids is no longer sent by the client — derive the unique set
    // of PO numbers straight from the submitted items instead.
    const poNumbers = [
      ...new Set(items.map((i) => i.poNumber).filter(Boolean)),
    ];

    // purchase_order linkage is best-effort: the PO numbers in a freshly
    // uploaded packing list may not exist in purchase_order yet, so any
    // failure here (missing table/column, no matching rows, query error)
    // is swallowed and simply skipped rather than blocking packing_list
    // creation.
    let conflictingPOs = [];
    let matchedPurchaseOrderIds = [];

    if (poNumbers.length > 0) {
      try {
        const [existing] = await connection.query(
          `
            SELECT id, po_number
            FROM freight_tracking_app.purchase_order
            WHERE po_number IN (?)
            AND packing_list_id IS NOT NULL
          `,
          [poNumbers],
        );
        conflictingPOs = existing;
      } catch (poErr) {
        console.warn(
          "purchase_order lookup failed, continuing without it:",
          poErr.message,
        );
      }
    }

    if (conflictingPOs.length > 0) {
      await connection.rollback();

      return res.status(409).json({
        success: false,
        message: "Some purchase orders are already assigned to a packing list",
        data: conflictingPOs,
      });
    }

    // Totals for the packing_list header row. Computed inline (rather than
    // via the shared summarize() helper) so a stale field name elsewhere in
    // the codebase can't silently reintroduce a NaN into these sums — every
    // addend goes through toNumber() first.
    const totals = items.reduce(
      (acc, r) => ({
        totalQuantity: acc.totalQuantity + toNumber(r.quantity, 0),
        totalCartons: acc.totalCartons + toNumber(r.ctn, 1),
        totalGrossWeight: acc.totalGrossWeight + toNumber(r.grossWeightKg, 0),
        totalNetWeight: acc.totalNetWeight + toNumber(r.netWeightKg, 0),
        totalCbm: acc.totalCbm + toNumber(r.cbm, 0),
      }),
      {
        totalQuantity: 0,
        totalCartons: 0,
        totalGrossWeight: 0,
        totalNetWeight: 0,
        totalCbm: 0,
      },
    );
    totals.totalGrossWeight = +totals.totalGrossWeight.toFixed(3);
    totals.totalNetWeight = +totals.totalNetWeight.toFixed(3);
    totals.totalCbm = +totals.totalCbm.toFixed(3);

    // 1. Create packing list (header) using totals derived from the submitted items
    const insertPackingListQuery = `
      INSERT INTO freight_tracking_app.packing_list
      (
        client_id,
        manufacturer_id,
        forwarder_id,
        date,
        gdn_id,
        grn_id,
        total_quantity,
        ship_to,
        document_date,
        total_cartons,
        total_gross_weight_kg,
        total_net_weight_kg,
        total_cbm,
        total_volume,
        shipping_mode,
        file_url,
        status,
        created_by,
        created_on
      )
      VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, NOW()
      )
    `;

    const [packingResult] = await connection.query(insertPackingListQuery, [
      client_id || null,
      manufacturer_id || null,
      forwarder_id || null,
      date || null,
      gdn_id || null,
      grn_id || null,
      totals.totalQuantity,
      ship_to || null,
      document_date || null,
      totals.totalCartons,
      totals.totalGrossWeight,
      totals.totalNetWeight,
      totals.totalCbm,
      total_volume || null,
      shipping_mode || null,
      file_url || null,
      status || null,
      created_by || null,
    ]);

    const packingListId = packingResult.insertId;

    // 1b. Generate packing_list_no now that we have the id: YYYYMMDD/shipping_mode/id
    const datePart = formatDateYYYYMMDD(date);
    const modePart = shipping_mode || "NA";
    const packingListNo = `PL-${datePart}/${modePart}/${packingListId}`;

    await connection.query(
      `
        UPDATE freight_tracking_app.packing_list
        SET packing_list_no = ?
        WHERE id = ?
      `,
      [packingListNo, packingListId],
    );

    // 2. Bulk insert the submitted line items, linked to the new packing list
    const itemValues = items.map((r) => [
      packingListId,
      r.poNumber,
      r.sku,
      r.itemName,
      r.color || null,
      r.size,
      r.co || null,
      toNumber(r.unitCost, 0),
      toNumber(r.quantity, 0),
      toNumber(r.ctn, 1),
      toNumber(r.grossWeightKg, 0),
      toNumber(r.netWeightKg, 0),
      r.ctnDemi || null,
      toNumber(r.cbm, 0),
      r.ctnNo != null ? String(r.ctnNo) : null,
      created_by || null,
    ]);

    await connection.query(
      `
        INSERT INTO freight_tracking_app.packing_list_items
          (shipment_id, poNumber, sku, itemName, color, size, co, unitCost,
           quantity, ctn, grossWeightKg, netWeightKg, ctnDemi, cbm, ctnNo, created_by)
        VALUES ?
      `,
      [itemValues],
    );

    // 3. Assign PO to packing list (best-effort, see note above)
    if (poNumbers.length > 0) {
      try {
        const [updateResult] = await connection.query(
          `
            UPDATE freight_tracking_app.purchase_order
            SET
              packing_list_id = ?,
              updated_by = ?,
              updated_on = NOW()
            WHERE po_number IN (?)
          `,
          [packingListId, created_by, poNumbers],
        );
        matchedPurchaseOrderIds = updateResult.affectedRows;
      } catch (poErr) {
        console.warn(
          "purchase_order linking failed, continuing without it:",
          poErr.message,
        );
      }
    }

    await connection.commit();

    res.status(201).json({
      success: true,
      message: "Packing list created successfully",
      packing_list_id: packingListId,
      packing_list_no: packingListNo,
      rowCount: items.length,
      poNumbers,
      purchaseOrdersLinked: matchedPurchaseOrderIds,
      totals,
      // items,
    });
  } catch (error) {
    await connection.rollback();

    res.status(500).json({
      success: false,
      message: "Failed to create packing list",
      error: error.message,
    });
  } finally {
    connection.release();
  }
};

exports.updatePackingList = async (req, res) => {
  const connection = await db.getConnection();

  const toNumber = (value, fallback = null) => {
    const n = typeof value === "number" ? value : parseFloat(value);
    return Number.isFinite(n) ? n : fallback;
  };

  try {
    await connection.beginTransaction();

    const { id } = req.params;

    const {
      client_id,
      manufacturer_id,
      forwarder_id,
      date,
      gdn_id,
      grn_id,
      ship_to,
      document_date,
      total_volume,
      shipping_mode,
      status,
      updated_by,
      items,
    } = req.body;

    if (!items || items.length === 0) {
      await connection.rollback();
      return res.status(400).json({
        success: false,
        message: "items is required",
      });
    }

    const [existing] = await connection.query(
      `SELECT * FROM freight_tracking_app.packing_list WHERE id = ?`,
      [id],
    );

    if (existing.length === 0) {
      await connection.rollback();
      return res.status(404).json({
        success: false,
        message: "Packing list not found",
      });
    }

    // Same up-front validation as createPackingList
    const invalidItems = [];
    items.forEach((r, index) => {
      const badFields = [];
      if (toNumber(r.quantity) === null) badFields.push("quantity");
      if (toNumber(r.grossWeightKg) === null) badFields.push("grossWeightKg");
      if (toNumber(r.netWeightKg) === null) badFields.push("netWeightKg");
      if (toNumber(r.cbm) === null) badFields.push("cbm");
      if (!r.poNumber) badFields.push("poNumber");
      if (!r.itemName) badFields.push("itemName");
      if (badFields.length > 0) {
        invalidItems.push({
          index,
          poNumber: r.poNumber,
          sku: r.sku,
          badFields,
        });
      }
    });

    if (invalidItems.length > 0) {
      await connection.rollback();
      return res.status(400).json({
        success: false,
        message: "Some items have missing or invalid numeric fields",
        invalidItems,
      });
    }

    const poNumbers = [
      ...new Set(items.map((i) => i.poNumber).filter(Boolean)),
    ];

    // Totals computed inline with toNumber guards — no summarize() helper
    const totals = items.reduce(
      (acc, r) => ({
        totalQuantity: acc.totalQuantity + toNumber(r.quantity, 0),
        totalCartons: acc.totalCartons + toNumber(r.ctn, 1),
        totalGrossWeight: acc.totalGrossWeight + toNumber(r.grossWeightKg, 0),
        totalNetWeight: acc.totalNetWeight + toNumber(r.netWeightKg, 0),
        totalCbm: acc.totalCbm + toNumber(r.cbm, 0),
      }),
      {
        totalQuantity: 0,
        totalCartons: 0,
        totalGrossWeight: 0,
        totalNetWeight: 0,
        totalCbm: 0,
      },
    );
    totals.totalGrossWeight = +totals.totalGrossWeight.toFixed(3);
    totals.totalNetWeight = +totals.totalNetWeight.toFixed(3);
    totals.totalCbm = +totals.totalCbm.toFixed(3);

    // 1. Update packing list header (DO NOT TOUCH created_by / created_on)
    await connection.query(
      `
        UPDATE freight_tracking_app.packing_list
        SET
          client_id = ?,
          manufacturer_id = ?,
          forwarder_id = ?,
          date = ?,
          gdn_id = ?,
          grn_id = ?,
          total_quantity = ?,
          ship_to = ?,
          document_date = ?,
          total_cartons = ?,
          total_gross_weight_kg = ?,
          total_net_weight_kg = ?,
          total_cbm = ?,
          total_volume = ?,
          shipping_mode = ?,
          status = ?,
          updated_by = ?,
          updated_on = NOW()
        WHERE id = ?
      `,
      [
        client_id,
        manufacturer_id || null,
        forwarder_id || null,
        date,
        gdn_id || null,
        grn_id || null,
        totals.totalQuantity,
        ship_to || null,
        document_date || null,
        totals.totalCartons,
        totals.totalGrossWeight,
        totals.totalNetWeight,
        totals.totalCbm,
        total_volume || null,
        shipping_mode || null,
        status || null,
        updated_by,
        id,
      ],
    );

    // 2. Replace line items: wipe old rows for this packing list, insert the new set
    await connection.query(
      `DELETE FROM freight_tracking_app.packing_list_items WHERE shipment_id = ?`,
      [id],
    );

    // Column set now matches createPackingList / the pdfjs parsing schema
    const itemValues = items.map((r) => [
      id,
      r.poNumber,
      r.sku,
      r.itemName,
      r.color || null,
      r.size,
      r.co || null,
      toNumber(r.unitCost, 0),
      toNumber(r.quantity, 0),
      toNumber(r.ctn, 1),
      toNumber(r.grossWeightKg, 0),
      toNumber(r.netWeightKg, 0),
      r.ctnDemi || null,
      toNumber(r.cbm, 0),
      r.ctnNo != null ? String(r.ctnNo) : null,
      updated_by || null,
    ]);

    await connection.query(
      `
        INSERT INTO freight_tracking_app.packing_list_items
          (shipment_id, poNumber, sku, itemName, color, size, co, unitCost,
           quantity, ctn, grossWeightKg, netWeightKg, ctnDemi, cbm, ctnNo, created_by)
        VALUES ?
      `,
      [itemValues],
    );

    // 3. Re-link purchase_order rows by po_number (best-effort)
    let purchaseOrdersLinked = 0;
    try {
      await connection.query(
        `
          UPDATE freight_tracking_app.purchase_order
          SET
            packing_list_id = NULL,
            updated_by = ?,
            updated_on = NOW()
          WHERE packing_list_id = ?
        `,
        [updated_by, id],
      );

      if (poNumbers.length > 0) {
        const [updateResult] = await connection.query(
          `
            UPDATE freight_tracking_app.purchase_order
            SET
              packing_list_id = ?,
              updated_by = ?,
              updated_on = NOW()
            WHERE po_number IN (?)
          `,
          [id, updated_by, poNumbers],
        );
        purchaseOrdersLinked = updateResult.affectedRows;
      }
    } catch (poErr) {
      console.warn(
        "purchase_order relinking failed, continuing without it:",
        poErr.message,
      );
    }

    await connection.commit();

    res.status(200).json({
      success: true,
      message: "Packing list updated successfully",
      packing_list_id: Number(id),
      rowCount: items.length,
      poNumbers,
      purchaseOrdersLinked,
      totals,
    });
  } catch (error) {
    await connection.rollback();
    console.error(error);

    res.status(500).json({
      success: false,
      message: "Failed to update packing list",
      error: error.message,
    });
  } finally {
    connection.release();
  }
};

// GET ALL Packing Lists

exports.getAllPackingLists = async (req, res) => {
  try {
    const { status, type } = req.query;

    let query = `
      SELECT
          pl.id AS packing_list_id,
          pl.packing_list_no,
          c.name AS client_name,
          m.name AS manufacturer_name,
          f.name AS forwarder_name,
          pl.date,
          pl.gdn_id,
          pl.grn_id,
          gdn.gdn_no,
          pl.ship_to,
          pl.document_date,
          pl.total_quantity,
          pl.total_cartons,
          pl.total_gross_weight_kg,
          pl.total_net_weight_kg,
          pl.total_cbm,
          pl.total_volume,
          pl.shipping_mode,
          pl.status,
          pl.created_by,
          pl.created_on,
          pl.updated_by,
          pl.updated_on,

          po.poNumber,
          po.po_quantity

      FROM freight_tracking_app.packing_list pl

      LEFT JOIN freight_tracking_app.clients c
          ON c.id = CAST(pl.client_id AS UNSIGNED)

      LEFT JOIN freight_tracking_app.clients m
          ON m.id = CAST(pl.manufacturer_id AS UNSIGNED)

      LEFT JOIN freight_tracking_app.clients f
          ON f.id = CAST(pl.forwarder_id AS UNSIGNED)

      LEFT JOIN freight_tracking_app.goods_deliver_notes gdn
          ON gdn.id = pl.gdn_id

      LEFT JOIN (
          SELECT
              pli.shipment_id AS packing_list_id,
              pli.poNumber,
              SUM(pli.quantity) AS po_quantity
          FROM freight_tracking_app.packing_list_items pli
          GROUP BY pli.shipment_id, pli.poNumber
      ) po
          ON po.packing_list_id = pl.id
    `;

    const conditions = [];
    const params = [];

    // Filter by status
    if (status) {
      conditions.push("pl.status = ?");
      params.push(status);
    }

    // Filter by shipping type
    if (type) {
      const shippingType = String(type).toUpperCase();

      if (shippingType === "AIR") {
        conditions.push("UPPER(pl.shipping_mode) = ?");
        params.push("AIR");
      } else if (shippingType === "SEA") {
        conditions.push("UPPER(pl.shipping_mode) IN (?, ?)");
        params.push("FCL", "LCL");
      } else {
        return res.status(400).json({
          success: false,
          message: "Invalid type. Allowed values: air, sea",
        });
      }
    }

    // Apply filters
    if (conditions.length > 0) {
      query += ` WHERE ${conditions.join(" AND ")}`;
    }

    query += ` ORDER BY pl.id DESC`;

    const [rows] = await db.query(query, params);

    const map = new Map();

    rows.forEach((r) => {
      if (!map.has(r.packing_list_id)) {
        map.set(r.packing_list_id, {
          packing_list_id: r.packing_list_id,
          packing_list_no: r.packing_list_no,
          client_name: r.client_name,
          manufacturer_name: r.manufacturer_name,
          forwarder_name: r.forwarder_name,
          gdn_id: r.gdn_id,
          gdn_no: r.gdn_no,
          grn_id: r.grn_id,
          ship_to: r.ship_to,
          date: r.date,
          document_date: r.document_date,
          total_quantity: r.total_quantity,
          total_cartons: r.total_cartons,
          total_gross_weight_kg: r.total_gross_weight_kg,
          total_net_weight_kg: r.total_net_weight_kg,
          total_cbm: r.total_cbm,
          total_volume: r.total_volume,
          status: r.status,
          shipping_mode: r.shipping_mode,
          created_by: r.created_by,
          created_on: r.created_on,
          updated_by: r.updated_by,
          updated_on: r.updated_on,
          purchase_orders: [],
        });
      }

      if (r.poNumber) {
        map.get(r.packing_list_id).purchase_orders.push({
          po_number: r.poNumber,
          po_id: null,
          po_quantity: r.po_quantity,
        });
      }
    });

    return res.status(200).json({
      success: true,
      data: Array.from(map.values()),
    });
  } catch (err) {
    console.error("Error fetching packing lists:", err);

    return res.status(500).json({
      success: false,
      message: err.message,
    });
  }
};

exports.getPackingListById = async (req, res) => {
  try {
    const { id } = req.params;

    // Get packing list
    const [rows] = await db.query(
      `
      SELECT 
        pl.id AS packing_list_id,
        pl.packing_list_no,
        c.name AS client_name,
        m.name AS manufacturer_name,
        f.name AS forwarder_name,
        pl.date,
        pl.gdn_id,
        gdn.gdn_no,
        pl.grn_id,
        pl.ship_to,
        pl.document_date,
        pl.total_quantity,
        pl.total_cartons,
        pl.total_gross_weight_kg,
        pl.total_net_weight_kg,
        pl.total_cbm,
        pl.total_volume,
        pl.shipping_mode,
        pl.status,
        pl.created_by,
        pl.created_on,
        pl.updated_by,
        pl.updated_on

      FROM freight_tracking_app.packing_list pl

      LEFT JOIN freight_tracking_app.clients c
        ON c.id = CAST(pl.client_id AS UNSIGNED)

      LEFT JOIN freight_tracking_app.clients m
        ON m.id = CAST(pl.manufacturer_id AS UNSIGNED)

      LEFT JOIN freight_tracking_app.clients f
        ON f.id = CAST(pl.forwarder_id AS UNSIGNED)

      LEFT JOIN freight_tracking_app.goods_deliver_notes gdn
        ON gdn.id = pl.gdn_id

      WHERE pl.id = ?
      `,
      [id],
    );

    if (rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Packing list not found",
      });
    }

    // Get packing list items
    const [items] = await db.query(
      `
      SELECT 
        id AS item_id,
        poNumber AS po_number,
        sku,
        itemName AS item_name,
        size,
        unitCost,
        quantity,
        ctn,
        grossWeightKg,
        netWeightKg,
        ctnDemi,
        cbm,
        ctnNo,
        color,
        co,
        created_by,
        created_at,
        updated_by,
        updated_on

      FROM freight_tracking_app.packing_list_items

      WHERE shipment_id = ?

      ORDER BY id ASC
      `,
      [id],
    );

    // Get distinct PO numbers from packing list items
    const poNumbers = [
      ...new Set(
        items
          .map((item) => item.po_number)
          .filter((po) => po !== null && po !== undefined && po !== ""),
      ),
    ];

    // Calculate quantity per PO
    const poQuantityMap = new Map();

    items.forEach((item) => {
      if (!item.po_number) return;

      const currentQuantity = poQuantityMap.get(item.po_number) || 0;

      poQuantityMap.set(
        item.po_number,
        currentQuantity + Number(item.quantity || 0),
      );
    });

    /*
     * Build purchase_orders directly from packing_list_items.
     *
     * We do NOT query purchase_order here because the current
     * purchase_order table does not contain po_number.
     */
    const purchaseOrders = poNumbers.map((po_number) => ({
      po_number,
      po_quantity: poQuantityMap.get(po_number) ?? null,
    }));

    const result = {
      packing_list_id: rows[0].packing_list_id,
      packing_list_no: rows[0].packing_list_no,

      client_name: rows[0].client_name,
      manufacturer_name: rows[0].manufacturer_name,
      forwarder_name: rows[0].forwarder_name,

      gdn_id: rows[0].gdn_id,
      gdn_no: rows[0].gdn_no,

      grn_id: rows[0].grn_id,

      ship_to: rows[0].ship_to,
      date: rows[0].date,
      document_date: rows[0].document_date,

      total_quantity: rows[0].total_quantity,
      total_cartons: rows[0].total_cartons,
      total_gross_weight_kg: rows[0].total_gross_weight_kg,
      total_net_weight_kg: rows[0].total_net_weight_kg,
      total_cbm: rows[0].total_cbm,
      total_volume: rows[0].total_volume,

      shipping_mode: rows[0].shipping_mode,
      status: rows[0].status,

      created_by: rows[0].created_by,
      created_on: rows[0].created_on,
      updated_by: rows[0].updated_by,
      updated_on: rows[0].updated_on,

      purchase_orders: purchaseOrders,
      items,
    };

    return res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    console.error("Error fetching packing list:", err);

    return res.status(500).json({
      success: false,
      message: err.message,
    });
  }
};

exports.uploadPackingListFile = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "No file uploaded",
      });
    }

    // Directory: <tmp>/uploads/packing-list  (only writable dir on Vercel)
    const uploadDir = path.join(os.tmpdir(), "uploads", "packing-list");

    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }

    const d = new Date();
    const dateStr = [
      String(d.getDate()).padStart(2, "0"),
      String(d.getMonth() + 1).padStart(2, "0"),
      d.getFullYear(),
    ].join("");
    const timeStr = [
      String(d.getHours()).padStart(2, "0"),
      String(d.getMinutes()).padStart(2, "0"),
    ].join("");
    const fileName = `packing-list-${dateStr}-${timeStr}.xlsx`;

    const filePath = path.join(uploadDir, fileName);

    // Save uploaded PDF to /tmp so the parser has a real path to write to
    fs.writeFileSync(filePath, req.file.buffer);

    const { rowCount, rowsFailedToParse, totals, items, parseErrors } =
      await convertPackingListPdfToExcelAndJson(req.file.buffer, filePath);

    return res.status(200).json({
      success: true,
      filename: fileName,
      // NOTE: this is no longer a real servable URL on Vercel — see below
      filePath: `/uploads/packing-list/${fileName}`,
      rowCount,
      rowsFailedToParse,
      totals,
      items,
      parseErrors,
    });
  } catch (err) {
    console.error("UPLOAD PACKING LIST ERROR:", err);

    return res.status(500).json({
      success: false,
      message: err.message,
    });
  }
};

exports.updatePackingListStatus = async (req, res) => {
  const connection = await db.getConnection();

  try {
    const { id, status } = req.params;
    const { updated_by } = req.body;

    if (!PACKING_LIST_STATUSES.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Must be one of: ${PACKING_LIST_STATUSES.join(", ")}`,
      });
    }

    const [result] = await connection.query(
      `
        UPDATE freight_tracking_app.packing_list
        SET
          status = ?,
          updated_by = ?,
          updated_on = NOW()
        WHERE id = ?
      `,
      [status, updated_by || null, id],
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: "Packing list not found",
      });
    }

    res.status(200).json({
      success: true,
      message: "Packing list status updated successfully",
      packing_list_id: Number(id),
      status,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to update packing list status",
      error: error.message,
    });
  } finally {
    connection.release();
  }
};

exports.getAllPackingListsByType = async (req, res) => {
  try {
    const { status, type } = req.query;

    let query = `
      SELECT
          pl.id AS packing_list_id,
          pl.packing_list_no,
          c.name AS client_name,
          m.name AS manufacturer_name,
          f.name AS forwarder_name,
          pl.date,
          pl.gdn_id,
          pl.grn_id,
          gdn.gdn_no,
          pl.ship_to,
          pl.document_date,
          pl.total_quantity,
          pl.total_cartons,
          pl.total_gross_weight_kg,
          pl.total_net_weight_kg,
          pl.total_cbm,
          pl.total_volume,
          pl.shipping_mode,
          pl.status,
          pl.created_by,
          pl.created_on,
          pl.updated_by,
          pl.updated_on,

          po.poNumber,
          po.po_quantity

      FROM freight_tracking_app.packing_list pl

      LEFT JOIN freight_tracking_app.clients c
          ON c.id = CAST(pl.client_id AS UNSIGNED)

      LEFT JOIN freight_tracking_app.clients m
          ON m.id = CAST(pl.manufacturer_id AS UNSIGNED)

      LEFT JOIN freight_tracking_app.clients f
          ON f.id = CAST(pl.forwarder_id AS UNSIGNED)

      LEFT JOIN freight_tracking_app.goods_deliver_notes gdn
          ON gdn.id = pl.gdn_id

      LEFT JOIN (
          SELECT
              pli.shipment_id AS packing_list_id,
              pli.poNumber,
              SUM(pli.quantity) AS po_quantity
          FROM freight_tracking_app.packing_list_items pli
          GROUP BY pli.shipment_id, pli.poNumber
      ) po
          ON po.packing_list_id = pl.id
    `;

    const conditions = [];
    const params = [];

    // Filter by status
    if (status) {
      conditions.push("pl.status = ?");
      params.push(status);
    }

    // Filter by shipping type
    if (type) {
      const shippingType = String(type).toUpperCase();

      if (shippingType === "AIR") {
        conditions.push("UPPER(pl.shipping_mode) = ?");
        params.push("AIR");
      } else if (shippingType === "FCL") {
        conditions.push("UPPER(pl.shipping_mode) = ?");
        params.push("FCL");
      } else if (shippingType === "LCL") {
        conditions.push("UPPER(pl.shipping_mode) = ?");
        params.push("LCL");
      } else {
        return res.status(400).json({
          success: false,
          message: "Invalid type. Allowed values: air, fcl, lcl",
        });
      }
    }

    // Apply filters
    if (conditions.length > 0) {
      query += ` WHERE ${conditions.join(" AND ")}`;
    }

    query += ` ORDER BY pl.id DESC`;

    const [rows] = await db.query(query, params);

    const map = new Map();

    rows.forEach((r) => {
      if (!map.has(r.packing_list_id)) {
        map.set(r.packing_list_id, {
          packing_list_id: r.packing_list_id,
          packing_list_no: r.packing_list_no,
          client_name: r.client_name,
          manufacturer_name: r.manufacturer_name,
          forwarder_name: r.forwarder_name,
          gdn_id: r.gdn_id,
          gdn_no: r.gdn_no,
          grn_id: r.grn_id,
          ship_to: r.ship_to,
          date: r.date,
          document_date: r.document_date,
          total_quantity: r.total_quantity,
          total_cartons: r.total_cartons,
          total_gross_weight_kg: r.total_gross_weight_kg,
          total_net_weight_kg: r.total_net_weight_kg,
          total_cbm: r.total_cbm,
          total_volume: r.total_volume,
          status: r.status,
          shipping_mode: r.shipping_mode,
          created_by: r.created_by,
          created_on: r.created_on,
          updated_by: r.updated_by,
          updated_on: r.updated_on,
          purchase_orders: [],
        });
      }

      if (r.poNumber) {
        map.get(r.packing_list_id).purchase_orders.push({
          po_number: r.poNumber,
          po_id: null,
          po_quantity: r.po_quantity,
        });
      }
    });

    return res.status(200).json({
      success: true,
      data: Array.from(map.values()),
    });
  } catch (err) {
    console.error("Error fetching packing lists:", err);

    return res.status(500).json({
      success: false,
      message: err.message,
    });
  }
};
