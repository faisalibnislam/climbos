//! DuckDB through duckdb-rs's bundled C API (`duckdb::ffi`).
//!
//! duckdb-rs's `Connection` hides its connection handle, and the engine needs
//! that handle for two things the high-level API doesn't offer: DuckDB's own
//! progress estimate for a running statement (`duckdb_query_progress`, which
//! moves the progress bars of 300M-row steps) and interrupting it from another
//! thread. So this module keeps raw handles and turns results into JSON the way
//! `@duckdb/node-api`'s `getRowObjectsJS()` did (BIGINT as a number when it
//! fits, dates as ISO text, lists as arrays, structs as objects).

use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::ptr;

use duckdb::ffi;
use serde_json::{json, Map, Value};

/// The database: one in-memory DuckDB instance with a memory cap and a spill folder (the people live in Parquet).
pub struct Db {
    raw: ffi::duckdb_database,
}

// SAFETY: a duckdb_database may be used from any thread (DuckDB's own locking); connections are made per thread of use.
unsafe impl Send for Db {}
unsafe impl Sync for Db {}

impl Db {
    /// Opens an in-memory database with these settings (memory_limit, threads, temp_directory...).
    pub fn open(config: &[(String, String)]) -> Result<Db, String> {
        unsafe {
            let mut cfg: ffi::duckdb_config = ptr::null_mut();
            if ffi::duckdb_create_config(&mut cfg) != ffi::DuckDBSuccess {
                return Err("DuckDB couldn't make a configuration.".into());
            }
            for (k, v) in config {
                let (ck, cv) = (cstr(k)?, cstr(v)?);
                if ffi::duckdb_set_config(cfg, ck.as_ptr(), cv.as_ptr()) != ffi::DuckDBSuccess {
                    ffi::duckdb_destroy_config(&mut cfg);
                    return Err(format!("DuckDB doesn't accept the setting {k} = {v}."));
                }
            }
            let mut db: ffi::duckdb_database = ptr::null_mut();
            let mut err: *mut c_char = ptr::null_mut();
            let path = cstr(":memory:")?;
            let state = ffi::duckdb_open_ext(path.as_ptr(), &mut db, cfg, &mut err);
            ffi::duckdb_destroy_config(&mut cfg);
            if state != ffi::DuckDBSuccess {
                let msg = if err.is_null() { "DuckDB couldn't start.".to_string() } else { take_cstring(err) };
                return Err(msg);
            }
            Ok(Db { raw: db })
        }
    }

    pub fn connect(&self) -> Result<Conn, String> {
        unsafe {
            let mut con: ffi::duckdb_connection = ptr::null_mut();
            if ffi::duckdb_connect(self.raw, &mut con) != ffi::DuckDBSuccess {
                return Err("DuckDB couldn't open a connection.".into());
            }
            Ok(Conn { raw: con })
        }
    }
}

impl Drop for Db {
    fn drop(&mut self) {
        unsafe { ffi::duckdb_close(&mut self.raw) }
    }
}

/// One connection. Statements on it run one at a time; `progress` and `interrupt` may be called from other threads
/// through a `ConnHandle`.
pub struct Conn {
    raw: ffi::duckdb_connection,
}

unsafe impl Send for Conn {}

/// A copy of the connection handle for progress and interrupt while a statement runs on another thread.
#[derive(Clone, Copy)]
pub struct ConnHandle(ffi::duckdb_connection);
unsafe impl Send for ConnHandle {}
unsafe impl Sync for ConnHandle {}

impl ConnHandle {
    /// DuckDB's estimate for the running statement: (percentage or -1, rows processed, rows to process).
    pub fn progress(&self) -> (f64, u64, u64) {
        let p = unsafe { ffi::duckdb_query_progress(self.0) };
        (p.percentage, p.rows_processed, p.total_rows_to_process)
    }
    pub fn interrupt(&self) {
        unsafe { ffi::duckdb_interrupt(self.0) }
    }
}

/// A result read whole: column names, column types (node-api's shape: typeId, plus entries for structs) and rows.
pub struct Table {
    pub names: Vec<String>,
    pub types: Vec<Value>,
    pub rows: Vec<Vec<Value>>,
}

impl Table {
    /// The rows as objects keyed by column name (getRowObjectsJS).
    pub fn objects(&self) -> Vec<Map<String, Value>> {
        self.rows
            .iter()
            .map(|r| self.names.iter().cloned().zip(r.iter().cloned()).collect())
            .collect()
    }
}

/// A parameter for a prepared statement ($1, $2... or ?).
pub enum Param {
    Null,
    Bool(bool),
    Int(i64),
    Double(f64),
    Text(String),
}

impl Param {
    pub fn from_json(v: &Value) -> Param {
        match v {
            Value::Null => Param::Null,
            Value::Bool(b) => Param::Bool(*b),
            Value::Number(n) => n.as_i64().map(Param::Int).unwrap_or_else(|| Param::Double(n.as_f64().unwrap_or(0.0))),
            Value::String(s) => Param::Text(s.clone()),
            other => Param::Text(other.to_string()),
        }
    }
}

/// One appended cell (the engine's appender kinds).
pub enum Cell {
    Null,
    Bool(bool),
    Int(i32),
    BigInt(i64),
    Double(f64),
    Text(String),
}

impl Conn {
    pub fn handle(&self) -> ConnHandle {
        ConnHandle(self.raw)
    }

    /// Runs SQL (one statement or several), discarding any result.
    pub fn run(&self, sql: &str) -> Result<(), String> {
        let mut res = self.query_raw(sql)?;
        unsafe { ffi::duckdb_destroy_result(&mut res) };
        Ok(())
    }

    /// Runs SQL with parameters, discarding any result.
    pub fn run_params(&self, sql: &str, params: &[Param]) -> Result<(), String> {
        if params.is_empty() {
            return self.run(sql);
        }
        let mut res = self.execute_prepared(sql, params)?;
        unsafe { ffi::duckdb_destroy_result(&mut res) };
        Ok(())
    }

    /// Runs SQL and reads the whole result.
    pub fn read(&self, sql: &str, params: &[Param]) -> Result<Table, String> {
        let mut res = if params.is_empty() { self.query_raw(sql)? } else { self.execute_prepared(sql, params)? };
        let out = unsafe { read_result(&mut res) };
        unsafe { ffi::duckdb_destroy_result(&mut res) };
        Ok(out)
    }

    /// Runs SQL and calls `each` with every row as it's read, a chunk (about 2,048 rows) at a time, so a large result
    /// never sits in memory whole. Columns come first.
    pub fn stream(&self, sql: &str, mut each: impl FnMut(&[String], Vec<Value>) -> Result<(), String>) -> Result<(), String> {
        // A streaming result: chunks are produced as they're fetched (a materialised one would hold all 300M rows).
        let mut res = self.query_streaming(sql)?;
        let out = unsafe { stream_result(&mut res, &mut each) };
        unsafe { ffi::duckdb_destroy_result(&mut res) };
        out
    }

    /// Appends rows to a table in one go.
    pub fn append(&self, table: &str, rows: impl IntoIterator<Item = Vec<Cell>>) -> Result<usize, String> {
        let mut app = Appender::new(self, table)?;
        let mut n = 0;
        for row in rows {
            app.row(&row)?;
            n += 1;
        }
        app.close()?;
        Ok(n)
    }

    fn query_raw(&self, sql: &str) -> Result<ffi::duckdb_result, String> {
        let c = cstr(sql)?;
        unsafe {
            let mut res: ffi::duckdb_result = std::mem::zeroed();
            if ffi::duckdb_query(self.raw, c.as_ptr(), &mut res) != ffi::DuckDBSuccess {
                let msg = result_error(&mut res);
                ffi::duckdb_destroy_result(&mut res);
                return Err(msg);
            }
            Ok(res)
        }
    }

    /// One SELECT as a streaming result (only the chunk being fetched is in memory).
    fn query_streaming(&self, sql: &str) -> Result<ffi::duckdb_result, String> {
        let c = cstr(sql)?;
        unsafe {
            let mut stmt: ffi::duckdb_prepared_statement = ptr::null_mut();
            if ffi::duckdb_prepare(self.raw, c.as_ptr(), &mut stmt) != ffi::DuckDBSuccess {
                let e = ffi::duckdb_prepare_error(stmt);
                let msg = if e.is_null() { "DuckDB couldn't prepare the statement.".into() } else { CStr::from_ptr(e).to_string_lossy().into_owned() };
                ffi::duckdb_destroy_prepare(&mut stmt);
                return Err(msg);
            }
            let mut pending: ffi::duckdb_pending_result = ptr::null_mut();
            let state = ffi::duckdb_pending_prepared_streaming(stmt, &mut pending);
            ffi::duckdb_destroy_prepare(&mut stmt);
            if state != ffi::DuckDBSuccess {
                let e = ffi::duckdb_pending_error(pending);
                let msg = if e.is_null() { "DuckDB couldn't start the statement.".into() } else { CStr::from_ptr(e).to_string_lossy().into_owned() };
                ffi::duckdb_destroy_pending(&mut pending);
                return Err(msg);
            }
            let mut res: ffi::duckdb_result = std::mem::zeroed();
            let state = ffi::duckdb_execute_pending(pending, &mut res);
            ffi::duckdb_destroy_pending(&mut pending);
            if state != ffi::DuckDBSuccess {
                let msg = result_error(&mut res);
                ffi::duckdb_destroy_result(&mut res);
                return Err(msg);
            }
            Ok(res)
        }
    }

    fn execute_prepared(&self, sql: &str, params: &[Param]) -> Result<ffi::duckdb_result, String> {
        let c = cstr(sql)?;
        unsafe {
            let mut stmt: ffi::duckdb_prepared_statement = ptr::null_mut();
            if ffi::duckdb_prepare(self.raw, c.as_ptr(), &mut stmt) != ffi::DuckDBSuccess {
                let e = ffi::duckdb_prepare_error(stmt);
                let msg = if e.is_null() { "DuckDB couldn't prepare the statement.".into() } else { CStr::from_ptr(e).to_string_lossy().into_owned() };
                ffi::duckdb_destroy_prepare(&mut stmt);
                return Err(msg);
            }
            for (i, p) in params.iter().enumerate() {
                let idx = (i + 1) as ffi::idx_t;
                let ok = match p {
                    Param::Null => ffi::duckdb_bind_null(stmt, idx),
                    Param::Bool(b) => ffi::duckdb_bind_boolean(stmt, idx, *b),
                    Param::Int(v) => ffi::duckdb_bind_int64(stmt, idx, *v),
                    Param::Double(v) => ffi::duckdb_bind_double(stmt, idx, *v),
                    Param::Text(s) => {
                        let cs = cstr(s)?;
                        ffi::duckdb_bind_varchar(stmt, idx, cs.as_ptr())
                    }
                };
                if ok != ffi::DuckDBSuccess {
                    ffi::duckdb_destroy_prepare(&mut stmt);
                    return Err(format!("DuckDB couldn't use parameter {}.", i + 1));
                }
            }
            let mut res: ffi::duckdb_result = std::mem::zeroed();
            let state = ffi::duckdb_execute_prepared(stmt, &mut res);
            ffi::duckdb_destroy_prepare(&mut stmt);
            if state != ffi::DuckDBSuccess {
                let msg = result_error(&mut res);
                ffi::duckdb_destroy_result(&mut res);
                return Err(msg);
            }
            Ok(res)
        }
    }
}

impl Drop for Conn {
    fn drop(&mut self) {
        unsafe { ffi::duckdb_disconnect(&mut self.raw) }
    }
}

/// Rows appended to a table (much faster than INSERT for thousands of rows).
pub struct Appender {
    raw: ffi::duckdb_appender,
}

impl Appender {
    pub fn new(conn: &Conn, table: &str) -> Result<Appender, String> {
        let t = cstr(table)?;
        unsafe {
            let mut app: ffi::duckdb_appender = ptr::null_mut();
            if ffi::duckdb_appender_create(conn.raw, ptr::null(), t.as_ptr(), &mut app) != ffi::DuckDBSuccess {
                let msg = appender_error(app).unwrap_or_else(|| format!("DuckDB can't append to {table}."));
                ffi::duckdb_appender_destroy(&mut app);
                return Err(msg);
            }
            Ok(Appender { raw: app })
        }
    }

    pub fn row(&mut self, cells: &[Cell]) -> Result<(), String> {
        unsafe {
            for c in cells {
                let ok = match c {
                    Cell::Null => ffi::duckdb_append_null(self.raw),
                    Cell::Bool(b) => ffi::duckdb_append_bool(self.raw, *b),
                    Cell::Int(v) => ffi::duckdb_append_int32(self.raw, *v),
                    Cell::BigInt(v) => ffi::duckdb_append_int64(self.raw, *v),
                    Cell::Double(v) => ffi::duckdb_append_double(self.raw, *v),
                    Cell::Text(s) => ffi::duckdb_append_varchar_length(self.raw, s.as_ptr() as *const c_char, s.len() as ffi::idx_t),
                };
                if ok != ffi::DuckDBSuccess {
                    return Err(appender_error(self.raw).unwrap_or_else(|| "DuckDB refused a value.".into()));
                }
            }
            if ffi::duckdb_appender_end_row(self.raw) != ffi::DuckDBSuccess {
                return Err(appender_error(self.raw).unwrap_or_else(|| "DuckDB refused a row.".into()));
            }
        }
        Ok(())
    }

    /// Writes the remaining rows; errors (a constraint, a wrong type) come out here.
    pub fn close(mut self) -> Result<(), String> {
        let r = unsafe {
            if ffi::duckdb_appender_close(self.raw) != ffi::DuckDBSuccess {
                Err(appender_error(self.raw).unwrap_or_else(|| "DuckDB couldn't finish appending.".into()))
            } else {
                Ok(())
            }
        };
        unsafe { ffi::duckdb_appender_destroy(&mut self.raw) };
        self.raw = ptr::null_mut();
        r
    }
}

impl Drop for Appender {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            unsafe { ffi::duckdb_appender_destroy(&mut self.raw) };
        }
    }
}

fn cstr(s: &str) -> Result<CString, String> {
    CString::new(s).map_err(|_| "The text holds a NUL character.".to_string())
}

unsafe fn take_cstring(p: *mut c_char) -> String {
    let s = CStr::from_ptr(p).to_string_lossy().into_owned();
    ffi::duckdb_free(p as *mut _);
    s
}

unsafe fn result_error(res: &mut ffi::duckdb_result) -> String {
    let e = ffi::duckdb_result_error(res);
    if e.is_null() {
        "DuckDB couldn't run the statement.".into()
    } else {
        CStr::from_ptr(e).to_string_lossy().into_owned()
    }
}

unsafe fn appender_error(app: ffi::duckdb_appender) -> Option<String> {
    if app.is_null() {
        return None;
    }
    let e = ffi::duckdb_appender_error(app);
    (!e.is_null()).then(|| CStr::from_ptr(e).to_string_lossy().into_owned())
}

// ---------------------------------------------------------------- reading results

/// A column's logical type, described once per result (children for lists, structs, maps, arrays, unions).
enum Ty {
    Bool,
    I8,
    I16,
    I32,
    I64,
    U8,
    U16,
    U32,
    U64,
    F32,
    F64,
    Hugeint,
    Uhugeint,
    Text,
    Blob,
    Date,
    /// TIMESTAMP family: units per second (1 for _S, 1e3 for _MS, 1e6 for TIMESTAMP and TIMESTAMP_TZ, 1e9 for _NS).
    Timestamp(i64),
    Time,
    Interval,
    Decimal { scale: u8, internal: u32 },
    Uuid,
    Enum { internal: u32, values: Vec<String> },
    List(Box<Ty>),
    Array(Box<Ty>, u64),
    Struct(Vec<(String, Ty)>),
    Map(Box<Ty>),
    Union(Vec<(String, Ty)>),
    Unsupported,
}

unsafe fn describe(lt: ffi::duckdb_logical_type) -> (Ty, Value) {
    let id = ffi::duckdb_get_type_id(lt);
    let mut extra = Map::new();
    let ty = match id {
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_BOOLEAN => Ty::Bool,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_TINYINT => Ty::I8,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_SMALLINT => Ty::I16,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_INTEGER => Ty::I32,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_BIGINT => Ty::I64,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_UTINYINT => Ty::U8,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_USMALLINT => Ty::U16,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_UINTEGER => Ty::U32,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_UBIGINT => Ty::U64,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_FLOAT => Ty::F32,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_DOUBLE => Ty::F64,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_HUGEINT => Ty::Hugeint,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_UHUGEINT => Ty::Uhugeint,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_VARCHAR => Ty::Text,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_BLOB => Ty::Blob,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_DATE => Ty::Date,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_TIMESTAMP | ffi::DUCKDB_TYPE_DUCKDB_TYPE_TIMESTAMP_TZ => Ty::Timestamp(1_000_000),
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_TIMESTAMP_S => Ty::Timestamp(1),
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_TIMESTAMP_MS => Ty::Timestamp(1_000),
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_TIMESTAMP_NS => Ty::Timestamp(1_000_000_000),
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_TIME => Ty::Time,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_INTERVAL => Ty::Interval,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_UUID => Ty::Uuid,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_DECIMAL => {
            let width = ffi::duckdb_decimal_width(lt);
            let scale = ffi::duckdb_decimal_scale(lt);
            extra.insert("width".into(), json!(width));
            extra.insert("scale".into(), json!(scale));
            Ty::Decimal { scale, internal: ffi::duckdb_decimal_internal_type(lt) }
        }
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_ENUM => {
            let n = ffi::duckdb_enum_dictionary_size(lt);
            let values = (0..n as u64).map(|i| take_cstring(ffi::duckdb_enum_dictionary_value(lt, i))).collect();
            Ty::Enum { internal: ffi::duckdb_enum_internal_type(lt), values }
        }
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_LIST => {
            let mut child = ffi::duckdb_list_type_child_type(lt);
            let (t, v) = describe(child);
            ffi::duckdb_destroy_logical_type(&mut child);
            extra.insert("valueType".into(), v);
            Ty::List(Box::new(t))
        }
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_ARRAY => {
            let mut child = ffi::duckdb_array_type_child_type(lt);
            let (t, v) = describe(child);
            ffi::duckdb_destroy_logical_type(&mut child);
            let size = ffi::duckdb_array_type_array_size(lt);
            extra.insert("valueType".into(), v);
            extra.insert("length".into(), json!(size));
            Ty::Array(Box::new(t), size)
        }
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_STRUCT => {
            let n = ffi::duckdb_struct_type_child_count(lt);
            let mut kids = Vec::new();
            let (mut names, mut types) = (Vec::new(), Vec::new());
            for i in 0..n {
                let name = take_cstring(ffi::duckdb_struct_type_child_name(lt, i));
                let mut child = ffi::duckdb_struct_type_child_type(lt, i);
                let (t, v) = describe(child);
                ffi::duckdb_destroy_logical_type(&mut child);
                names.push(json!(name));
                types.push(v);
                kids.push((name, t));
            }
            extra.insert("entryNames".into(), Value::Array(names));
            extra.insert("entryTypes".into(), Value::Array(types));
            Ty::Struct(kids)
        }
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_MAP => {
            // A map is a list of {key, value} structs underneath.
            let mut k = ffi::duckdb_map_type_key_type(lt);
            let mut v = ffi::duckdb_map_type_value_type(lt);
            let (kt, kv) = describe(k);
            let (vt, vv) = describe(v);
            ffi::duckdb_destroy_logical_type(&mut k);
            ffi::duckdb_destroy_logical_type(&mut v);
            extra.insert("keyType".into(), kv);
            extra.insert("valueType".into(), vv);
            Ty::Map(Box::new(Ty::Struct(vec![("key".into(), kt), ("value".into(), vt)])))
        }
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_UNION => {
            let n = ffi::duckdb_union_type_member_count(lt);
            let mut kids = Vec::new();
            for i in 0..n {
                let name = take_cstring(ffi::duckdb_union_type_member_name(lt, i));
                let mut child = ffi::duckdb_union_type_member_type(lt, i);
                let (t, _) = describe(child);
                ffi::duckdb_destroy_logical_type(&mut child);
                kids.push((name, t));
            }
            Ty::Union(kids)
        }
        _ => Ty::Unsupported,
    };
    extra.insert("typeId".into(), json!(id));
    (ty, Value::Object(extra))
}

unsafe fn columns(res: &mut ffi::duckdb_result) -> (Vec<String>, Vec<Ty>, Vec<Value>) {
    let n = ffi::duckdb_column_count(res);
    let mut names = Vec::with_capacity(n as usize);
    let mut tys = Vec::with_capacity(n as usize);
    let mut types = Vec::with_capacity(n as usize);
    for i in 0..n {
        let p = ffi::duckdb_column_name(res, i);
        names.push(if p.is_null() { String::new() } else { CStr::from_ptr(p).to_string_lossy().into_owned() });
        let mut lt = ffi::duckdb_column_logical_type(res, i);
        let (t, v) = describe(lt);
        ffi::duckdb_destroy_logical_type(&mut lt);
        tys.push(t);
        types.push(v);
    }
    (names, tys, types)
}

unsafe fn read_result(res: &mut ffi::duckdb_result) -> Table {
    let (names, tys, types) = columns(res);
    let mut rows = Vec::new();
    loop {
        let mut chunk = ffi::duckdb_fetch_chunk(*res);
        if chunk.is_null() {
            break;
        }
        let size = ffi::duckdb_data_chunk_get_size(chunk);
        if size == 0 {
            ffi::duckdb_destroy_data_chunk(&mut chunk);
            break;
        }
        let vecs: Vec<ffi::duckdb_vector> = (0..tys.len()).map(|c| ffi::duckdb_data_chunk_get_vector(chunk, c as u64)).collect();
        for r in 0..size {
            rows.push(tys.iter().zip(&vecs).map(|(t, v)| cell(t, *v, r)).collect());
        }
        ffi::duckdb_destroy_data_chunk(&mut chunk);
    }
    Table { names, types, rows }
}

unsafe fn stream_result(res: &mut ffi::duckdb_result, each: &mut impl FnMut(&[String], Vec<Value>) -> Result<(), String>) -> Result<(), String> {
    let (names, tys, _) = columns(res);
    loop {
        let mut chunk = ffi::duckdb_fetch_chunk(*res);
        if chunk.is_null() {
            return Ok(());
        }
        let size = ffi::duckdb_data_chunk_get_size(chunk);
        if size == 0 {
            ffi::duckdb_destroy_data_chunk(&mut chunk);
            return Ok(());
        }
        let vecs: Vec<ffi::duckdb_vector> = (0..tys.len()).map(|c| ffi::duckdb_data_chunk_get_vector(chunk, c as u64)).collect();
        for r in 0..size {
            let row = tys.iter().zip(&vecs).map(|(t, v)| cell(t, *v, r)).collect();
            if let Err(e) = each(&names, row) {
                ffi::duckdb_destroy_data_chunk(&mut chunk);
                return Err(e);
            }
        }
        ffi::duckdb_destroy_data_chunk(&mut chunk);
    }
}

/// Integers past 2^53 come back as text, as the engine's `rows()` did with node-api's bigints.
fn big(v: i128) -> Value {
    if v.unsigned_abs() <= (1u128 << 53) {
        json!(v as i64)
    } else {
        Value::String(v.to_string())
    }
}

fn float(v: f64) -> Value {
    serde_json::Number::from_f64(v).map(Value::Number).unwrap_or(Value::Null)
}

unsafe fn at<T: Copy>(v: ffi::duckdb_vector, i: u64) -> T {
    *(ffi::duckdb_vector_get_data(v) as *const T).add(i as usize)
}

unsafe fn string_at(v: ffi::duckdb_vector, i: u64) -> Vec<u8> {
    let s = (ffi::duckdb_vector_get_data(v) as *mut ffi::duckdb_string_t).add(i as usize);
    let len = ffi::duckdb_string_t_length(*s) as usize;
    let data = ffi::duckdb_string_t_data(s) as *const u8;
    std::slice::from_raw_parts(data, len).to_vec()
}

fn hugeint(lower: u64, upper: i64) -> i128 {
    ((upper as i128) << 64) | lower as i128
}

unsafe fn int_of(internal: u32, v: ffi::duckdb_vector, i: u64) -> i128 {
    match internal {
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_TINYINT => at::<i8>(v, i) as i128,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_SMALLINT => at::<i16>(v, i) as i128,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_INTEGER => at::<i32>(v, i) as i128,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_BIGINT => at::<i64>(v, i) as i128,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_UTINYINT => at::<u8>(v, i) as i128,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_USMALLINT => at::<u16>(v, i) as i128,
        ffi::DUCKDB_TYPE_DUCKDB_TYPE_UINTEGER => at::<u32>(v, i) as i128,
        _ => {
            let h: ffi::duckdb_hugeint = at(v, i);
            hugeint(h.lower, h.upper)
        }
    }
}

/// Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Like JavaScript's Date.toISOString(): "2026-12-01T10:20:30.123Z".
pub fn iso_millis(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let (y, m, d) = civil(days);
    let (h, mi, s, milli) = (rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000);
    if (0..=9999).contains(&y) {
        format!("{y:04}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{milli:03}Z")
    } else {
        format!("{}{:06}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{milli:03}Z", if y < 0 { "-" } else { "+" }, y.abs())
    }
}

unsafe fn cell(t: &Ty, v: ffi::duckdb_vector, i: u64) -> Value {
    let validity = ffi::duckdb_vector_get_validity(v);
    if !validity.is_null() && !ffi::duckdb_validity_row_is_valid(validity, i) {
        return Value::Null;
    }
    match t {
        Ty::Bool => Value::Bool(at::<bool>(v, i)),
        Ty::I8 => json!(at::<i8>(v, i)),
        Ty::I16 => json!(at::<i16>(v, i)),
        Ty::I32 => json!(at::<i32>(v, i)),
        Ty::I64 => big(at::<i64>(v, i) as i128),
        Ty::U8 => json!(at::<u8>(v, i)),
        Ty::U16 => json!(at::<u16>(v, i)),
        Ty::U32 => json!(at::<u32>(v, i)),
        Ty::U64 => big(at::<u64>(v, i) as i128),
        Ty::F32 => float(at::<f32>(v, i) as f64),
        Ty::F64 => float(at::<f64>(v, i)),
        Ty::Hugeint => {
            let h: ffi::duckdb_hugeint = at(v, i);
            big(hugeint(h.lower, h.upper))
        }
        Ty::Uhugeint => {
            let h: ffi::duckdb_uhugeint = at(v, i);
            let u = ((h.upper as u128) << 64) | h.lower as u128;
            if u <= (1u128 << 53) {
                json!(u as u64)
            } else {
                Value::String(u.to_string())
            }
        }
        Ty::Text => Value::String(String::from_utf8_lossy(&string_at(v, i)).into_owned()),
        Ty::Blob => Value::String(string_at(v, i).iter().map(|b| *b as char).collect()),
        Ty::Date => Value::String(iso_millis(at::<i32>(v, i) as i64 * 86_400_000)),
        Ty::Timestamp(per_sec) => {
            let raw = at::<i64>(v, i);
            let ms = match per_sec {
                1 => raw.saturating_mul(1000),
                1_000 => raw,
                1_000_000 => raw.div_euclid(1000),
                _ => raw.div_euclid(1_000_000),
            };
            Value::String(iso_millis(ms))
        }
        Ty::Time => json!(at::<i64>(v, i)),
        Ty::Interval => {
            let iv: ffi::duckdb_interval = at(v, i);
            json!({ "months": iv.months, "days": iv.days, "micros": iv.micros })
        }
        Ty::Decimal { scale, internal } => {
            let raw = int_of(*internal, v, i);
            float(raw as f64 / 10f64.powi(*scale as i32))
        }
        Ty::Uuid => {
            let h: ffi::duckdb_hugeint = at(v, i);
            // DuckDB flips the top bit so UUIDs sort as unsigned.
            let u = (((h.upper as u64) ^ (1u64 << 63)) as u128) << 64 | h.lower as u128;
            let s = format!("{u:032x}");
            Value::String(format!("{}-{}-{}-{}-{}", &s[0..8], &s[8..12], &s[12..16], &s[16..20], &s[20..32]))
        }
        Ty::Enum { internal, values } => {
            let idx = match *internal {
                ffi::DUCKDB_TYPE_DUCKDB_TYPE_UTINYINT => at::<u8>(v, i) as usize,
                ffi::DUCKDB_TYPE_DUCKDB_TYPE_USMALLINT => at::<u16>(v, i) as usize,
                _ => at::<u32>(v, i) as usize,
            };
            values.get(idx).map(|s| Value::String(s.clone())).unwrap_or(Value::Null)
        }
        Ty::List(child) => {
            let e: ffi::duckdb_list_entry = at(v, i);
            let kid = ffi::duckdb_list_vector_get_child(v);
            Value::Array((e.offset..e.offset + e.length).map(|j| cell(child, kid, j)).collect())
        }
        Ty::Array(child, size) => {
            let kid = ffi::duckdb_array_vector_get_child(v);
            Value::Array((i * size..(i + 1) * size).map(|j| cell(child, kid, j)).collect())
        }
        Ty::Struct(kids) => {
            let mut m = Map::new();
            for (k, (name, kt)) in kids.iter().enumerate() {
                m.insert(name.clone(), cell(kt, ffi::duckdb_struct_vector_get_child(v, k as u64), i));
            }
            Value::Object(m)
        }
        Ty::Map(entry) => {
            let e: ffi::duckdb_list_entry = at(v, i);
            let kid = ffi::duckdb_list_vector_get_child(v);
            Value::Array((e.offset..e.offset + e.length).map(|j| cell(entry, kid, j)).collect())
        }
        Ty::Union(kids) => {
            // Child 0 is the tag; members follow.
            let tag: u8 = at(ffi::duckdb_struct_vector_get_child(v, 0), i);
            match kids.get(tag as usize) {
                Some((name, kt)) => json!({ "tag": name, "value": cell(kt, ffi::duckdb_struct_vector_get_child(v, tag as u64 + 1), i) }),
                None => Value::Null,
            }
        }
        Ty::Unsupported => Value::Null,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Db {
        Db::open(&[("threads".into(), "2".into()), ("memory_limit".into(), "256MB".into())]).unwrap()
    }

    #[test]
    fn reads_types_like_node_api() {
        let d = db();
        let c = d.connect().unwrap();
        let t = c
            .read(
                "select 1::integer as i, 9007199254740993::bigint as big, 42::bigint as b, 1.5::double as f, 'x' as s, null::varchar as n,
                   [1, 2]::integer[] as l, {'a': 1, 'b': 'z'} as st, date '2026-12-01' as d, timestamp '2026-12-01 10:20:30.123' as ts,
                   12.34::decimal(10, 2) as dec, 170141183460469231731687303715884105727::hugeint as h, 'ab'::blob as bl,
                   'a1b2c3d4-0000-4000-8000-000000000001'::uuid as u, map {'k': 1} as mp, true as yes,
                   repeat('long text past twelve bytes', 2) as long",
                &[],
            )
            .unwrap();
        let o = &t.objects()[0];
        assert_eq!(o["i"], json!(1));
        assert_eq!(o["big"], json!("9007199254740993"));
        assert_eq!(o["b"], json!(42));
        assert_eq!(o["f"], json!(1.5));
        assert_eq!(o["s"], json!("x"));
        assert_eq!(o["n"], Value::Null);
        assert_eq!(o["l"], json!([1, 2]));
        assert_eq!(o["st"], json!({"a": 1, "b": "z"}));
        assert_eq!(o["d"], json!("2026-12-01T00:00:00.000Z"));
        assert_eq!(o["ts"], json!("2026-12-01T10:20:30.123Z"));
        assert_eq!(o["dec"], json!(12.34));
        assert_eq!(o["h"], json!("170141183460469231731687303715884105727"));
        assert_eq!(o["u"], json!("a1b2c3d4-0000-4000-8000-000000000001"));
        assert_eq!(o["mp"], json!([{"key": "k", "value": 1}]));
        assert_eq!(o["yes"], json!(true));
        assert_eq!(o["long"], json!("long text past twelve byteslong text past twelve bytes"));
        assert_eq!(t.types[6]["typeId"], json!(24));
        assert_eq!(t.types[7]["entryNames"], json!(["a", "b"]));
    }

    #[test]
    fn appends_params_and_errors() {
        let d = db();
        let c = d.connect().unwrap();
        c.run("create table t (a integer, b varchar, c double, d boolean, e bigint)").unwrap();
        c.append("t", vec![vec![Cell::Int(1), Cell::Text("x".into()), Cell::Double(2.5), Cell::Bool(true), Cell::BigInt(1 << 40)], vec![Cell::Null, Cell::Null, Cell::Null, Cell::Null, Cell::Null]])
            .unwrap();
        let t = c.read("select count(*) as n, max(e) as e from t where b = $1", &[Param::Text("x".into())]).unwrap();
        assert_eq!(t.objects()[0]["n"], json!(1));
        assert_eq!(t.objects()[0]["e"], json!(1u64 << 40));
        assert!(c.run("select * from nope").unwrap_err().contains("nope"));
        // Several statements in one call, as the engine's macros are sent.
        c.run("create macro two() as 2; create table u as select two() as x").unwrap();
        assert_eq!(c.read("select x from u", &[]).unwrap().rows[0][0], json!(2));
    }

    #[test]
    fn interrupts_from_another_thread() {
        let d = db();
        let c = d.connect().unwrap();
        let h = c.handle();
        let t = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(200));
            let _ = h.progress();
            h.interrupt();
        });
        let r = c.run("select count(*) from range(10000000000) a");
        t.join().unwrap();
        assert!(r.unwrap_err().to_lowercase().contains("interrupt"));
    }

    #[test]
    fn streams_large_results() {
        let d = db();
        let c = d.connect().unwrap();
        let mut n = 0u64;
        let mut sum = 0i64;
        c.stream("select range as i, 'x' || range as s from range(1000000)", |names, row| {
            assert_eq!(names, ["i", "s"]);
            n += 1;
            sum += row[0].as_i64().unwrap();
            Ok(())
        })
        .unwrap();
        assert_eq!((n, sum), (1_000_000, 499_999_500_000));
        assert!(c.stream("select * from nope", |_, _| Ok(())).unwrap_err().contains("nope"));
    }

    #[test]
    fn iso_dates() {
        assert_eq!(iso_millis(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_millis(-1), "1969-12-31T23:59:59.999Z");
        assert_eq!(iso_millis(1_764_584_430_123), "2025-12-01T10:20:30.123Z");
    }
}
