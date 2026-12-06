"""Optional host and full nvidia-smi XML telemetry, without executing GPU work."""
import math
import re
import xml.etree.ElementTree as ET


def numeric(value):
    match = re.search(r"[-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?", str(value or "").replace(",", ""))
    if not match:
        return None
    number = float(match.group(0))
    return number if math.isfinite(number) else None


def parse_xml(text):
    result = {}
    if not text.strip():
        return result
    try:
        root = ET.fromstring(text)
    except ET.ParseError:
        return result
    numeric_fields = {
        "fan_pct": "fan_speed", "graphics_clock_mhz": "clocks/graphics_clock",
        "sm_clock_mhz": "clocks/sm_clock", "memory_clock_mhz": "clocks/mem_clock",
        "max_graphics_clock_mhz": "max_clocks/graphics_clock", "max_memory_clock_mhz": "max_clocks/mem_clock",
        "pcie_generation": "pci/pci_gpu_link_info/pcie_gen/current_link_gen",
        "pcie_generation_max": "pci/pci_gpu_link_info/pcie_gen/max_link_gen",
        "pcie_width": "pci/pci_gpu_link_info/link_widths/current_link_width",
        "pcie_width_max": "pci/pci_gpu_link_info/link_widths/max_link_width",
        "ecc_uncorrected": "ecc_errors/volatile/uncorrected/total",
        "ecc_corrected": "ecc_errors/volatile/corrected/total",
        "gpu_slowdown_temp_c": "temperature/gpu_temp_slow_threshold",
    }
    string_fields = {"serial": "serial", "vbios": "vbios_version", "compute_mode": "compute_mode",
                     "mig_mode": "mig_mode/current_mig", "ecc_mode": "ecc_mode/current_ecc",
                     "persistence_mode": "persistence_mode", "pci_bus": "pci/pci_bus_id"}
    for gpu in root.findall("gpu"):
        uuid = gpu.findtext("uuid")
        if not uuid:
            continue
        record = {key: numeric(gpu.findtext(path)) for key, path in numeric_fields.items()}
        for key, old_name, new_name in (("ecc_uncorrected", "double_bit", "uncorrectable"), ("ecc_corrected", "single_bit", "correctable")):
            if record[key] is None:
                record[key] = numeric(gpu.findtext(f"ecc_errors/volatile/{old_name}/total"))
            if record[key] is None:
                parts = [numeric(gpu.findtext(f"ecc_errors/volatile/{name}_{new_name}")) for name in ("sram", "dram")]
                if all(value is not None for value in parts):
                    record[key] = sum(parts)
        record.update({key: (gpu.findtext(path) or "").strip() or None for key, path in string_fields.items()})
        record["clock_limits"] = [child.tag.removeprefix("clocks_event_reason_").replace("_", " ")
                                 for name in ("clocks_event_reasons", "clocks_throttle_reasons")
                                 for child in gpu.findall(name + "/*") if (child.text or "").strip().lower() == "active"]
        result[uuid.strip()] = record
    return result


def parse_host(headers):
    memory = headers.get("MEMINFO", "")
    def kib(key):
        match = re.search(rf"\b{key}:?=(\d+)", memory)
        return round(int(match.group(1)) / 1024, 1) if match else None
    load = headers.get("LOAD", "").split()
    fs = headers.get("FS", "").split()
    result = {"cpu_threads": numeric(headers.get("CPU")), "load": [numeric(value) for value in load[:3]],
              "memory_total_mib": kib("MemTotal"), "memory_available_mib": kib("MemAvailable"),
              "kernel": headers.get("KERNEL"), "os": headers.get("OS"), "filesystem": None}
    if len(fs) >= 6:
        try:
            result["filesystem"] = {"device": fs[0], "total_bytes": int(fs[1]), "used_bytes": int(fs[2]),
                                    "available_bytes": int(fs[3]), "used_pct": int(fs[4].rstrip("%")), "mount": " ".join(fs[5:])}
        except ValueError:
            pass
    return result


def parse_process_details(lines):
    details = {}
    for line in lines:
        parts = line.split(None, 5)
        if len(parts) == 6 and parts[0].isdigit():
            details[int(parts[0])] = {"owner": parts[1], "cpu_pct": numeric(parts[2]),
                                     "host_memory_pct": numeric(parts[3]), "elapsed": parts[4], "executable": parts[5]}
    return details
