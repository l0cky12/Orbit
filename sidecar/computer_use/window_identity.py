"""Read-only, HWND-scoped Windows UI Automation. No page content or executable input."""
import ctypes as c
from ctypes import wintypes as w
from contextlib import ExitStack
from uuid import UUID

ole = c.OleDLL("ole32")
arrays = c.OleDLL("oleaut32")
ptr = c.c_void_p
arrays.SafeArrayGetLBound.argtypes = arrays.SafeArrayGetUBound.argtypes = [ptr, w.UINT, c.POINTER(w.LONG)]
arrays.SafeArrayGetElement.argtypes = [ptr, c.POINTER(w.LONG), ptr]
arrays.SafeArrayDestroy.argtypes = [ptr]


class Variant(c.Structure):
    # Win64 VARIANT, limited to VT_I4 and VT_BOOL.
    _fields_ = [("vt", w.WORD), ("reserved", w.WORD * 3), ("value", c.c_long), ("pad", c.c_byte * 12)]


def method(obj, index, *types):
    table = c.cast(obj, c.POINTER(c.POINTER(ptr))).contents
    return c.WINFUNCTYPE(c.HRESULT, ptr, *types)(table[index])


def selected_tab(hwnd):
    """Return the selected TabItem runtime ID, never its label. Fail closed if inaccessible."""
    with ExitStack() as cleanup:
        ole.CoInitializeEx(None, 0)
        cleanup.callback(c.windll.ole32.CoUninitialize)

        def owned(value):
            if not value.value:
                raise RuntimeError("Cannot identify the selected tab. No input sent.")
            cleanup.callback(method(value, 2), value)  # IUnknown::Release
            return value

        def get(obj, index, *args):
            result = ptr()
            method(obj, index, *(type(a) for a in args), c.POINTER(ptr))(obj, *args, c.byref(result))
            return owned(result)

        def guid(value):
            return (c.c_byte * 16).from_buffer_copy(UUID(value).bytes_le)

        automation = ptr()
        ole.CoCreateInstance(guid("ff48dba4-60ef-4201-aa87-54103eef594e"), None, 1,
                             guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee"), c.byref(automation))
        owned(automation)
        # IUIAutomation::ElementFromHandle, CreatePropertyCondition, CreateAndCondition.
        root = get(automation, 6, w.HWND(hwnd))
        tab = get(automation, 23, c.c_int(30003), Variant(vt=3, value=50019))
        selected = get(automation, 23, c.c_int(30079), Variant(vt=11, value=-1))
        condition = get(automation, 25, tab, selected)
        # IUIAutomationElement::FindFirst(TreeScope_Descendants), GetRuntimeId.
        item = get(root, 5, c.c_int(4), condition)
        array = ptr()
        method(item, 4, c.POINTER(ptr))(item, c.byref(array))
        if not array.value:
            raise RuntimeError("No stable tab identity.")
        cleanup.callback(arrays.SafeArrayDestroy, array)
        low, high = w.LONG(), w.LONG()
        arrays.SafeArrayGetLBound(array, 1, c.byref(low))
        arrays.SafeArrayGetUBound(array, 1, c.byref(high))
        if not 0 <= high.value - low.value < 128:
            raise RuntimeError("Invalid tab identity.")
        result = []
        for i in range(low.value, high.value + 1):
            value = c.c_int()
            arrays.SafeArrayGetElement(array, c.byref(w.LONG(i)), c.byref(value))
            result.append(value.value)
        return tuple(result)
